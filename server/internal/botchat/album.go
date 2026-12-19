package botchat

import (
	"cmp"
	"context"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

const (
	defaultAlbumWindow = time.Second
	maxAlbumPages      = 4
	albumProcessLimit  = 50 * time.Second
)

// An album arrives as separate messages that share a MediaGroupID. The caption
// can land on any page, so pages wait together for a short quiet period.
type albumKey struct {
	chatID  int64
	groupID string
}

type pendingAlbum struct {
	sender     models.User
	pages      []models.Message
	generation int
	timer      *time.Timer
}

type albumCollector struct {
	mu       sync.Mutex
	closed   bool
	pending  map[albumKey]*pendingAlbum
	inflight sync.WaitGroup
}

func (s *Service) albumDelay() time.Duration {
	if s != nil && s.albumWindow > 0 {
		return s.albumWindow
	}
	return defaultAlbumWindow
}

// Close stops album timers and recognizes whatever pages have already arrived.
func (s *Service) Close() {
	if s == nil {
		return
	}
	s.albums.mu.Lock()
	s.albums.closed = true
	keys := make([]albumKey, 0, len(s.albums.pending))
	for key, entry := range s.albums.pending {
		if entry.timer != nil {
			entry.timer.Stop()
		}
		keys = append(keys, key)
	}
	s.albums.mu.Unlock()
	for _, key := range keys {
		s.flushAlbum(key, 0)
	}
	s.albums.inflight.Wait()
}

func (s *chatSession) enqueueAlbum(ctx context.Context, msg *models.Message) bool {
	if msg == nil || msg.MediaGroupID == "" || (len(msg.Photo) == 0 && msg.Document == nil) || msg.From == nil {
		return false
	}
	if s.state.Mode == domain.ChatModeSymptom {
		return false
	}
	command, _ := splitCommand(strings.TrimSpace(msg.Caption))
	if isSymptomCommand(command) {
		return false
	}
	if !s.requireCar(ctx, msg.ID) {
		return true
	}
	evicted, ok := s.rememberAlbumPage(msg)
	if !ok {
		return false
	}
	for _, id := range evicted {
		if err := s.store.SkipTelegramMessage(ctx, s.state.ChatID, id); err != nil {
			slog.Warn("skip extra album page", "error", err)
		}
	}
	return true
}

func (s *Service) rememberAlbumPage(msg *models.Message) (evicted []int, ok bool) {
	key := albumKey{chatID: msg.Chat.ID, groupID: msg.MediaGroupID}
	page := cloneAlbumMessage(msg)
	s.albums.mu.Lock()
	defer s.albums.mu.Unlock()
	if s.albums.closed {
		return nil, false
	}
	if s.albums.pending == nil {
		s.albums.pending = make(map[albumKey]*pendingAlbum)
	}
	entry := s.albums.pending[key]
	if entry == nil {
		entry = &pendingAlbum{sender: *msg.From}
		s.albums.pending[key] = entry
	}
	for _, existing := range entry.pages {
		if page.ID > 0 && existing.ID == page.ID {
			s.armAlbumTimerLocked(key, entry)
			return nil, true
		}
	}
	entry.pages = append(entry.pages, page)
	slices.SortFunc(entry.pages, func(a, b models.Message) int {
		return cmp.Compare(a.ID, b.ID)
	})
	for len(entry.pages) > maxAlbumPages {
		last := entry.pages[len(entry.pages)-1]
		entry.pages = entry.pages[:len(entry.pages)-1]
		if last.ID > 0 {
			evicted = append(evicted, last.ID)
		}
	}
	s.armAlbumTimerLocked(key, entry)
	return evicted, true
}

func (s *Service) armAlbumTimerLocked(key albumKey, entry *pendingAlbum) {
	entry.generation++
	generation := entry.generation
	if entry.timer != nil {
		entry.timer.Stop()
	}
	delay := s.albumDelay()
	entry.timer = time.AfterFunc(delay, func() {
		s.flushAlbum(key, generation)
	})
}

func (s *Service) flushAlbum(key albumKey, generation int) {
	unlock := s.locks.lock(key.chatID)
	defer unlock()

	s.albums.mu.Lock()
	entry := s.albums.pending[key]
	if entry == nil || (generation != 0 && entry.generation != generation) {
		s.albums.mu.Unlock()
		return
	}
	delete(s.albums.pending, key)
	if entry.timer != nil {
		entry.timer.Stop()
	}
	pages := append([]models.Message(nil), entry.pages...)
	sender := entry.sender
	s.albums.inflight.Add(1)
	s.albums.mu.Unlock()
	defer s.albums.inflight.Done()

	s.processAlbum(key, sender, pages)
}

func (s *Service) processAlbum(key albumKey, sender models.User, pages []models.Message) {
	if len(pages) == 0 || s.messenger == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), albumProcessLimit)
	defer cancel()
	defer s.skipAlbumPages(key.chatID, pages)

	session, err := s.openChat(ctx, sender, "", false)
	if err != nil {
		slog.Error("open telegram album", "error", err)
		_, _ = s.messenger.Send(ctx, key.chatID, OutgoingMessage{Text: "Не удалось открыть гараж. Попробуйте ещё раз."}.withSupport(s.supportURL))
		return
	}
	ctx = store.WithActor(ctx, session.user.ID)
	ctx = store.WithAnalyticsSource(ctx, "telegram")
	session.readOnly = !session.carWritable(ctx)
	if session.readOnly {
		session.reply(ctx, key.chatID, OutgoingMessage{Text: session.readOnlyNotice()}.withSupport(s.supportURL))
		return
	}
	if !session.requireCar(ctx, pages[0].ID) {
		return
	}
	msgs := make([]*models.Message, len(pages))
	for i := range pages {
		msgs[i] = &pages[i]
	}
	session.handleFiles(ctx, key.chatID, msgs, session.albumIsEstimate(pages))
}

func (s *chatSession) albumIsEstimate(pages []models.Message) bool {
	if s.awaitingEstimate() {
		return true
	}
	for _, page := range pages {
		raw := strings.TrimSpace(page.Caption)
		if estimateMention.MatchString(raw) || estimateHeading.MatchString(raw) {
			return true
		}
		if page.Document != nil && estimateMention.MatchString(page.Document.FileName) {
			return true
		}
	}
	return false
}

func (s *Service) skipAlbumPages(chatID int64, pages []models.Message) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for _, page := range pages {
		if err := s.store.SkipTelegramMessage(ctx, chatID, page.ID); err != nil {
			slog.Warn("record album page", "error", err)
		}
	}
}

func cloneAlbumMessage(msg *models.Message) models.Message {
	cp := *msg
	if msg.From != nil {
		from := *msg.From
		cp.From = &from
	}
	if len(msg.Photo) > 0 {
		cp.Photo = append([]models.PhotoSize(nil), msg.Photo...)
	}
	if msg.Document != nil {
		doc := *msg.Document
		cp.Document = &doc
	}
	return cp
}
