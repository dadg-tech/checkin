package reminders

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/ai"
	app "checkin/server/internal/app/reminders"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot"
)

var ErrUnavailable = errors.New("reminder delivery unavailable")

type Sender interface {
	SendReminder(ctx context.Context, chatID int64, text string, linkURL string) (int64, error)
}

type TelegramSender struct {
	bot             *bot.Bot
	pollingDisabled bool
}

func NewTelegramSenderWithBot(client *bot.Bot) *TelegramSender {
	return &TelegramSender{bot: client}
}

type RunHooks struct {
	OnBeat            func()
	OnHealthyPing     func(ctx context.Context)
	OnCheckError      func(err error)
	MaxSleepChunk     time.Duration
	HeartbeatInterval time.Duration
	CheckTimeout      time.Duration
}

type RuntimeHealth struct {
	Enabled           bool   `json:"enabled"`
	Running           bool   `json:"running"`
	InQuietHours      bool   `json:"inQuietHours"`
	IntervalSeconds   int64  `json:"intervalSeconds,omitempty"`
	LastBeatAt        string `json:"lastBeatAt,omitempty"`
	LastCheckAt       string `json:"lastCheckAt,omitempty"`
	LastSuccessAt     string `json:"lastSuccessAt,omitempty"`
	LastError         string `json:"lastError,omitempty"`
	ConsecutiveErrors int    `json:"consecutiveErrors"`
	Stale             bool   `json:"stale"`
}

type Service struct {
	ai             *ai.Service
	weather        weatherForecast
	sendHours      Hours
	store          StorePort
	garage         *store.GarageRepo
	channels       *Channels
	forCar         func(domain.CarScope) CarPort
	sender         Sender
	publicURL      *url.URL
	clock          func() time.Time
	checkMu        sync.Mutex
	pilotAvailable func(context.Context) bool
	access         *access.Gate

	hooksMu sync.RWMutex
	hooks   RunHooks

	healthMu          sync.RWMutex
	loopEnabled       bool
	loopRunning       bool
	inQuietHours      bool
	interval          time.Duration
	maxStale          time.Duration
	lastBeatAt        time.Time
	lastCheckAt       time.Time
	lastSuccessAt     time.Time
	lastError         string
	consecutiveErrors int
}

func New(db *store.Store, sender Sender, publicURL string, clock func() time.Time) (*Service, error) {
	var base *url.URL
	if publicURL != "" {
		var err error
		base, err = url.Parse(publicURL)
		if err != nil || (base.Scheme != "https" && base.Scheme != "http") || base.Hostname() == "" || base.User != nil {
			return nil, errors.New("APP_PUBLIC_URL must be an absolute HTTP or HTTPS URL")
		}
	}
	if clock == nil {
		clock = time.Now
	}
	return &Service{
		store: db, garage: db.GarageRepo,
		forCar: func(scope domain.CarScope) CarPort { return db.ForCar(scope) },
		sender: sender, publicURL: base, clock: clock, sendHours: Hours{end: 24},
	}, nil
}

func (s *Service) SetSendHours(hours Hours) {
	s.sendHours = hours
}

func (s *Service) SetAI(service *ai.Service) {
	s.ai = service
}

func (s *Service) SetAccess(gate *access.Gate) {
	if s != nil {
		s.access = gate
	}
}

func (s *Service) SetRunHooks(hooks RunHooks) {
	if s == nil {
		return
	}
	s.hooksMu.Lock()
	defer s.hooksMu.Unlock()
	s.hooks = hooks
}

func (s *Service) RuntimeHealth() RuntimeHealth {
	if s == nil {
		return RuntimeHealth{}
	}
	now := s.clock().UTC()
	s.healthMu.RLock()
	defer s.healthMu.RUnlock()

	h := RuntimeHealth{
		Enabled:           s.loopEnabled,
		Running:           s.loopRunning,
		InQuietHours:      s.inQuietHours,
		IntervalSeconds:   int64(s.interval.Seconds()),
		LastError:         s.lastError,
		ConsecutiveErrors: s.consecutiveErrors,
	}
	if !s.lastBeatAt.IsZero() {
		h.LastBeatAt = s.lastBeatAt.UTC().Format(time.RFC3339)
		if s.loopEnabled && s.maxStale > 0 && now.Sub(s.lastBeatAt.UTC()) > s.maxStale {
			h.Stale = true
		}
	}
	if !s.lastCheckAt.IsZero() {
		h.LastCheckAt = s.lastCheckAt.UTC().Format(time.RFC3339)
	}
	if !s.lastSuccessAt.IsZero() {
		h.LastSuccessAt = s.lastSuccessAt.UTC().Format(time.RFC3339)
	}
	if s.loopEnabled && !s.loopRunning {
		h.Stale = true
	}
	return h
}

func (s *Service) SetPilotAvailability(available func(context.Context) bool) {
	s.checkMu.Lock()
	defer s.checkMu.Unlock()
	s.pilotAvailable = available
}

func (s *Service) Available() bool {
	return s != nil && (s.sender != nil || s.channels != nil && (s.channels.push != nil || s.channels.ntfy != nil || s.channels.email != nil))
}

func (s *Service) Status(ctx context.Context, scope domain.CarScope) (domain.RemindersStatus, error) {
	deliveries, err := s.forCar(scope).ReminderDeliveries(ctx)
	return domain.RemindersStatus{
		BotConfigured: s != nil && s.sender != nil, PublicURLConfigured: s.publicURL != nil, RecentDeliveries: deliveries,
	}, err
}

// CheckAll is an explicit full pass for diagnostics, including skipped items.
// The background worker reads only due jobs via CheckDue.
func (s *Service) CheckAll(ctx context.Context) (domain.ReminderCheckResult, error) {
	return s.checkAll(ctx, Hours{end: 24})
}

func (s *Service) checkAll(ctx context.Context, hours Hours) (domain.ReminderCheckResult, error) {
	if !s.Available() {
		return domain.ReminderCheckResult{}, ErrUnavailable
	}
	scopes, err := s.store.ActiveCarScopes(ctx)
	if err != nil {
		return domain.ReminderCheckResult{}, err
	}
	jobs := make([]store.ReminderJob, len(scopes))
	for i, scope := range scopes {
		jobs[i].Scope = scope
	}
	return s.checkJobs(ctx, hours, jobs, false)
}

func (s *Service) CheckDue(ctx context.Context, hours Hours) (domain.ReminderCheckResult, error) {
	if !s.Available() {
		return domain.ReminderCheckResult{}, ErrUnavailable
	}
	now := s.clock()
	if hours.wait(now) > 0 {
		return domain.ReminderCheckResult{}, nil
	}
	jobs, err := s.store.DueReminderJobs(ctx, now)
	if err != nil {
		return domain.ReminderCheckResult{}, err
	}
	return s.checkJobs(ctx, hours, jobs, true)
}

func (s *Service) checkJobs(ctx context.Context, hours Hours, jobs []store.ReminderJob, scheduled bool) (domain.ReminderCheckResult, error) {
	// This prefix keeps timestamps in the cutoff second regardless of fractional precision.
	cutoff := s.clock().UTC().Add(-90 * 24 * time.Hour).Format("2006-01-02T15:04:05")
	if _, err := s.store.PruneAIDigestInsights(ctx, cutoff); err != nil {
		slog.Warn("prune AI digest insights", "error", err)
	}
	var result domain.ReminderCheckResult
	var checkErrors error
	if err := s.sendTokenExpiryWarnings(ctx, hours); err != nil {
		checkErrors = errors.Join(checkErrors, fmt.Errorf("token expiry warnings: %w", err))
	}
	for len(jobs) > 0 {
		job := jobs[0]
		jobs = jobs[1:]
		if err := ctx.Err(); err != nil {
			return result, errors.Join(checkErrors, err)
		}
		var carResult domain.ReminderCheckResult
		var err error
		if scheduled {
			now := s.clock()
			if hours.wait(now) > 0 {
				break
			}
			claimed, ok, claimErr := s.store.ClaimReminderJob(ctx, job, now)
			if claimErr != nil {
				return result, errors.Join(checkErrors, claimErr)
			}
			if !ok {
				// The snapshot is ordered by owner and fuel rotation. Don't let
				// a second worker overtake a busy car for the same owner's quota.
				for len(jobs) > 0 && jobs[0].Scope.UserID == job.Scope.UserID {
					jobs = jobs[1:]
				}
				continue
			}
			carResult, err = s.checkClaimedJob(ctx, hours, claimed)
		} else {
			carResult, _, err = s.checkJob(ctx, hours, job, false)
		}
		result.Checked += carResult.Checked
		result.Skipped += carResult.Skipped
		result.Sent += carResult.Sent
		if err != nil {
			checkErrors = errors.Join(checkErrors, fmt.Errorf("check reminders for car %d: %w", job.Scope.CarID, err))
		}
	}
	return result, checkErrors
}

// A nil plan leaves the job due. A zero time parks it until the next write.
func (s *Service) checkJob(ctx context.Context, hours Hours, job store.ReminderJob, scheduled bool) (domain.ReminderCheckResult, *time.Time, error) {
	var result domain.ReminderCheckResult
	now := s.clock()
	scope := job.Scope
	skip, err := s.readOnly(ctx, scope.UserID)
	if err != nil {
		return result, nil, err
	}
	if skip {
		// Membership can change outside the app. Recheck on a later tick.
		next := now.Add(time.Hour)
		return result, &next, nil
	}
	if scheduled && hours.wait(s.clock()) > 0 {
		return result, nil, nil
	}
	var weatherHours *Hours
	if scheduled {
		weatherHours = &hours
	}
	result, err = s.checkAndSend(ctx, scope, weatherHours)
	if errors.Is(err, app.ErrBusy) {
		return result, nil, nil
	}
	if ctx.Err() != nil || (scheduled && hours.wait(s.clock()) > 0) {
		return result, nil, errors.Join(err, ctx.Err())
	}
	telegram, telegramErr := s.telegramEnabled(ctx, scope.UserID)
	err = errors.Join(err, telegramErr)
	if telegram {
		if reportErr := s.sendMonthlyReport(ctx, scope); reportErr != nil {
			err = errors.Join(err, fmt.Errorf("monthly report: %w", reportErr))
		}
		if digestErr := s.sendWeeklyDigest(ctx, scope); digestErr != nil {
			err = errors.Join(err, fmt.Errorf("weekly digest: %w", digestErr))
		}
		if recErr := s.sendRecommendations(ctx, scope); recErr != nil {
			err = errors.Join(err, fmt.Errorf("recommendations: %w", recErr))
		}
		if fuelErr := s.sendMissedFuel(ctx, scope, hours); fuelErr != nil {
			err = errors.Join(err, fmt.Errorf("fuel reminder: %w", fuelErr))
		}
	}
	if !scheduled || err != nil || hours.wait(s.clock()) > 0 {
		return result, nil, err
	}
	next, err := s.store.NextReminderRun(ctx, job, now, monthlyReportTime(now))
	return result, &next, err
}

// Hours limits automatic checks and weather follow-ups.
type Hours struct{ start, end int }

func ParseHours(raw string) (Hours, error) {
	from, to, ok := strings.Cut(raw, "-")
	start, errStart := strconv.Atoi(from)
	end, errEnd := strconv.Atoi(to)
	if !ok || errStart != nil || errEnd != nil || start < 0 || start >= end || end > 24 {
		return Hours{}, errors.New("expected a range of local hours, e.g. 09-21 or 00-24")
	}
	return Hours{start, end}, nil
}

func (hours Hours) wait(now time.Time) time.Duration {
	if now.Hour() >= hours.start && now.Hour() < hours.end {
		return 0
	}
	day := now.Day()
	if now.Hour() >= hours.end {
		day++
	}
	return time.Date(now.Year(), now.Month(), day, hours.start, 0, 0, 0, now.Location()).Sub(now)
}

func (s *Service) Run(ctx context.Context, interval time.Duration, hours Hours) {
	if !s.Available() || interval <= 0 {
		return
	}
	s.hooksMu.RLock()
	hooks := s.hooks
	s.hooksMu.RUnlock()

	maxSleepChunk := hooks.MaxSleepChunk
	if maxSleepChunk <= 0 {
		maxSleepChunk = 5 * time.Minute
	}
	heartbeatInterval := hooks.HeartbeatInterval
	if heartbeatInterval <= 0 {
		heartbeatInterval = 15 * time.Minute
	}
	checkTimeout := hooks.CheckTimeout
	if checkTimeout <= 0 {
		checkTimeout = 10 * time.Minute
	}
	maxStale := max(maxSleepChunk*3, 15*time.Minute)

	now := s.clock()
	s.healthMu.Lock()
	s.loopEnabled = true
	s.loopRunning = true
	s.interval = interval
	s.maxStale = maxStale
	s.lastBeatAt = now.UTC()
	s.healthMu.Unlock()
	defer func() {
		s.healthMu.Lock()
		s.loopRunning = false
		s.healthMu.Unlock()
	}()

	nextCheckAt := now
	var lastPingAt time.Time

	pingIfDue := func(at time.Time, force bool) {
		if hooks.OnHealthyPing == nil {
			return
		}
		if force || lastPingAt.IsZero() || at.Sub(lastPingAt) >= heartbeatInterval {
			lastPingAt = at
			hooks.OnHealthyPing(ctx)
		}
	}

	for ctx.Err() == nil {
		now = s.clock()
		quietDelay := hours.wait(now)
		var sleepFor time.Duration

		if quietDelay > 0 {
			s.healthMu.Lock()
			s.inQuietHours = true
			s.lastBeatAt = now.UTC()
			consecErr := s.consecutiveErrors
			s.healthMu.Unlock()
			if hooks.OnBeat != nil {
				hooks.OnBeat()
			}
			if consecErr == 0 {
				pingIfDue(now, false)
			}
			sleepFor = min(quietDelay, maxSleepChunk)
		} else {
			s.healthMu.Lock()
			s.inQuietHours = false
			s.healthMu.Unlock()

			if !now.Before(nextCheckAt) {
				checkCtx, cancel := context.WithTimeout(ctx, checkTimeout)
				_, err := s.CheckDue(checkCtx, hours)
				cancel()

				finished := s.clock()
				s.healthMu.Lock()
				s.lastBeatAt = finished.UTC()
				s.lastCheckAt = finished.UTC()
				if err != nil && ctx.Err() == nil {
					s.lastError = "reminder_check_failed"
					s.consecutiveErrors++
				} else if err == nil {
					s.lastSuccessAt = finished.UTC()
					s.lastError = ""
					s.consecutiveErrors = 0
				}
				s.healthMu.Unlock()

				if hooks.OnBeat != nil {
					hooks.OnBeat()
				}
				if err != nil && ctx.Err() == nil {
					slog.Error("check reminders", "error", err)
					if hooks.OnCheckError != nil {
						hooks.OnCheckError(err)
					}
				} else if err == nil {
					pingIfDue(finished, true)
				}
				nextCheckAt = finished.Add(interval)
				sleepFor = min(interval, maxSleepChunk)
			} else {
				s.healthMu.Lock()
				s.lastBeatAt = now.UTC()
				consecErr := s.consecutiveErrors
				s.healthMu.Unlock()
				if hooks.OnBeat != nil {
					hooks.OnBeat()
				}
				if consecErr == 0 {
					pingIfDue(now, false)
				}
				sleepFor = min(nextCheckAt.Sub(now), maxSleepChunk)
			}
		}

		if sleepFor <= 0 {
			sleepFor = time.Second
		}
		timer := time.NewTimer(sleepFor)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (s *Service) readOnly(ctx context.Context, userID domain.UserID) (bool, error) {
	if s == nil || s.access == nil {
		return false, nil
	}
	ok, err := s.access.AllowsWrite(ctx, userID)
	return !ok, err
}

func (s *Service) link(carID domain.CarID, itemID int64, notification string) string {
	if s.publicURL == nil {
		return ""
	}
	link := *s.publicURL
	if link.Path == "" {
		link.Path = "/"
	}
	query := link.Query()
	query.Set("car", strconv.FormatInt(int64(carID), 10))
	query.Set("tab", "maintenance")
	query.Set("item", strconv.FormatInt(itemID, 10))
	query.Set("notification", notification)
	link.RawQuery = query.Encode()
	return link.String()
}

func (s *Service) maintenanceListLink(carID domain.CarID, notification string) string {
	if s.publicURL == nil {
		return ""
	}
	link := *s.publicURL
	if link.Path == "" {
		link.Path = "/"
	}
	query := link.Query()
	query.Set("car", strconv.FormatInt(int64(carID), 10))
	query.Set("tab", "maintenance")
	query.Set("notification", notification)
	link.RawQuery = query.Encode()
	return link.String()
}

func (s *Service) pollingEnabled() bool {
	sender, ok := s.sender.(*TelegramSender)
	return ok && !sender.pollingDisabled
}
