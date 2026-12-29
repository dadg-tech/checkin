package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"time"

	"checkin/server/internal/domain"
)

var telegramChannelReady = `u.telegram_id > 0 AND u.telegram_id <> ` + strconv.FormatInt(domain.LocalAccountID, 10) + ` AND u.notify_channel_telegram <> 0`

const webPushChannelReady = `u.notify_channel_web_push <> 0 AND EXISTS (
    SELECT 1 FROM web_push_subscriptions sub WHERE sub.user_id=u.id)`
const ntfyChannelReady = `u.notify_channel_ntfy <> 0 AND u.ntfy_topic <> ''`
const emailChannelReady = `u.notify_channel_email <> 0 AND u.notify_email <> '' AND u.notify_email_verified_at IS NOT NULL`

var anyChannelReady = `((` + telegramChannelReady + `) OR (` + webPushChannelReady + `) OR (` + ntfyChannelReady + `) OR (` + emailChannelReady + `))`

var reminderJobHasRecipient = `(` + anyChannelReady + ` OR EXISTS (
            SELECT 1 FROM maintenance_items m JOIN car_members a ON a.car_id = c.id AND a.owner_user_id = c.user_id
                AND a.member_user_id = m.assigned_user_id AND a.revoked_at IS NULL
            JOIN users u ON u.id = a.member_user_id
            WHERE m.car_id = c.id AND ` + anyChannelReady + `
            AND (u.notify_due_soon <> 0 OR u.notify_overdue <> 0)
        ))`

func channelReadySQL(channel domain.NotificationChannel) string {
	switch channel {
	case domain.ChannelTelegram:
		return telegramChannelReady
	case domain.ChannelWebPush:
		return webPushChannelReady
	case domain.ChannelNtfy:
		return ntfyChannelReady
	case domain.ChannelEmail:
		return emailChannelReady
	default:
		return "FALSE"
	}
}

// ReminderJob is a snapshot. A concurrent write invalidates its revision.
type ReminderJob struct {
	Scope    domain.CarScope
	revision int64
	token    string
}

func (s *ReminderJobRepo) DueReminderJobs(ctx context.Context, now time.Time) ([]ReminderJob, error) { // Convert coalesced wake-ups to deadlines before taking the snapshot.
	// Later writes set the deadline back to zero and advance the revision.
	// A crash between statements leaves the promoted jobs due.
	_, err := s.DB.ExecContext(ctx, `
		UPDATE reminder_schedule SET next_run_at = ? WHERE next_run_at = 0`, now.Unix())
	if err != nil {
		return nil, err
	}
	// Start at the time index. Preserve the rotation between one owner's cars
	// when they compete for the same missed-fuel notification allowance.
	rows, err := s.DB.QueryContext(ctx, `
		SELECT c.user_id, c.id, q.revision
		FROM reminder_schedule q
		JOIN cars c ON c.id = q.car_id
		JOIN users u ON u.id = c.user_id
		WHERE q.next_run_at > 0 AND q.next_run_at <= ? AND c.archived_at IS NULL AND `+reminderJobHasRecipient+`
		ORDER BY c.user_id, COALESCE((SELECT MAX(id) FROM missed_fuel_reminders WHERE car_id = c.id), 0), c.id`, now.Unix())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var jobs []ReminderJob
	for rows.Next() {
		var job ReminderJob
		if err := rows.Scan(&job.Scope.UserID, &job.Scope.CarID, &job.revision); err != nil {
			return nil, err
		}
		jobs = append(jobs, job)
	}
	return jobs, rows.Err()
}

// Use SQLite's clock for leases, independent of the local scheduling clock.
const ReminderJobLease = time.Minute

var errReminderLeaseLost = errors.New("reminder job lease lost")

func (s *ReminderJobRepo) ClaimReminderJob(ctx context.Context, job ReminderJob, now time.Time) (ReminderJob, bool, error) {
	job.token = rand.Text()
	leaseNow := time.Now().Unix()
	res, err := s.DB.ExecContext(ctx, `UPDATE reminder_schedule SET lease_token = ?, lease_until = ?
		WHERE car_id = ? AND revision = ? AND next_run_at > 0 AND next_run_at <= ?
			AND lease_until <= ? AND EXISTS (
				SELECT 1 FROM cars c JOIN users u ON u.id = c.user_id
				WHERE c.id = reminder_schedule.car_id AND c.user_id = ? AND c.archived_at IS NULL AND `+reminderJobHasRecipient+`
			)`, job.token, leaseNow+int64(ReminderJobLease/time.Second), job.Scope.CarID, job.revision, now.Unix(), leaseNow, job.Scope.UserID)
	if err != nil {
		return ReminderJob{}, false, err
	}
	n, err := res.RowsAffected()
	return job, n == 1, err
}

// Writes can invalidate the plan while delivery is in progress. Keep exclusive
// ownership until delivery ends, even if the revision has already changed.
func (s *ReminderJobRepo) RenewReminderJob(ctx context.Context, job ReminderJob) error {
	leaseNow := time.Now().Unix()
	return checkReminderLease(s.DB.ExecContext(ctx, `UPDATE reminder_schedule SET lease_until = ?
		WHERE car_id = ? AND lease_token = ? AND lease_until > ?`, leaseNow+int64(ReminderJobLease/time.Second), job.Scope.CarID, job.token, leaseNow))
}

func (s *ReminderJobRepo) ReleaseReminderJob(ctx context.Context, job ReminderJob) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE reminder_schedule SET lease_token = NULL, lease_until = 0
		WHERE car_id = ? AND lease_token = ?`, job.Scope.CarID, job.token)
	return err
}

// Drop the lease but preserve any wake-up that arrived during Telegram I/O.
func (s *ReminderJobRepo) FinishReminderJob(ctx context.Context, job ReminderJob, next time.Time) error {
	var at any
	if !next.IsZero() {
		at = next.Unix()
	}
	return checkReminderLease(s.DB.ExecContext(ctx, `UPDATE reminder_schedule SET
		next_run_at = CASE WHEN revision = ? THEN ? ELSE next_run_at END,
		revision = revision + 1, lease_token = NULL, lease_until = 0
		WHERE car_id = ? AND lease_token = ? AND lease_until > ?`, job.revision, at, job.Scope.CarID, job.token, time.Now().Unix()))
}

func checkReminderLease(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n != 1 {
		return errReminderLeaseLost
	}
	return err
}

// The scheduler only needs the next possible change. Delivery still evaluates
// the complete domain rules, snoozes, user preferences and deduplication keys.
func (s *ReminderJobRepo) NextReminderRun(ctx context.Context, job ReminderJob, now, reportAt time.Time) (time.Time, error) {
	var day sql.NullString
	var pendingWarranty, monthly, weekly, recommendations bool
	digestAt := WeeklyDigestTime(now)
	var fuelAfter, reportRetry sql.NullInt64
	dateSubDays := func(col, daysExpr string) string {
		if s.IsPostgres() {
			return "to_char(" + col + "::date - (" + daysExpr + ") * interval '1 day', 'YYYY-MM-DD')"
		}
		return "date(" + col + ", '-' || (" + daysExpr + ") || ' days')"
	}
	dateAddDays := func(col string, days int) string {
		if s.IsPostgres() {
			return fmt.Sprintf("to_char(%s::date + %d, 'YYYY-MM-DD')", col, days)
		}
		if days >= 0 {
			return fmt.Sprintf("date(%s, '+%d days')", col, days)
		}
		return fmt.Sprintf("date(%s, '%d days')", col, days)
	}
	maxTwo := func(a, b string) string {
		return "CASE WHEN (" + a + ") > (" + b + ") THEN (" + a + ") ELSE (" + b + ") END"
	}
	err := s.DB.QueryRowContext(ctx, `
		SELECT (SELECT MIN(day) FROM (
			SELECT MIN(remind_on) AS day FROM scheduled_reminders WHERE car_id = ?1 AND sent_at IS NULL
				AND (weather_follow_up=0 OR u.notify_weather=1)
			UNION ALL SELECT MIN(next_due_date) FROM expense_templates
    WHERE car_id = ?1 AND `+unremindedRecurringTemplate+`
   UNION ALL SELECT MIN(remind_on) FROM reminder_snoozes WHERE car_id = ?1 AND remind_on > ?2
			UNION ALL SELECT MIN(`+dateSubDays("due_date", "remind_days_before")+`) FROM maintenance_items
				WHERE car_id = ?1 AND due_date IS NOT NULL AND `+dateSubDays("due_date", "remind_days_before")+` > ?2
			UNION ALL SELECT MIN(`+dateAddDays("due_date", 1)+`) FROM maintenance_items WHERE car_id = ?1 AND due_date >= ?2
			UNION ALL SELECT `+dateAddDays("odometer_updated_at", 30)+` FROM cars
				WHERE id = ?1 AND odometer_updated_at IS NOT NULL AND `+dateAddDays("odometer_updated_at", 30)+` > ?2 AND EXISTS (
					SELECT 1 FROM maintenance_items WHERE car_id = ?1 AND due_odometer_km IS NOT NULL)
			UNION ALL SELECT MIN(`+dateAddDays("end_date", -30)+`) FROM insurance_policies
				WHERE car_id = ?1 AND `+dateAddDays("end_date", -30)+` > ?2
			UNION ALL SELECT MIN(`+dateAddDays("end_date", -14)+`) FROM insurance_policies
				WHERE car_id = ?1 AND `+dateAddDays("end_date", -14)+` > ?2
			UNION ALL SELECT MIN(`+dateAddDays("end_date", -3)+`) FROM insurance_policies
				WHERE car_id = ?1 AND `+dateAddDays("end_date", -3)+` > ?2
		) AS due_dates),
		EXISTS (SELECT 1 FROM warranties WHERE car_id = ?1 AND notified_at IS NULL),
		(u.notify_monthly_report <> 0 AND u.notify_monthly_report_explicit <> 0) AND (EXISTS (SELECT 1 FROM expenses WHERE car_id = ?1)
			OR EXISTS (SELECT 1 FROM odometer_readings WHERE car_id = ?1)
			OR EXISTS (SELECT 1 FROM maintenance_items WHERE car_id = ?1)),
		CASE WHEN u.notify_missed_fuel <> 0 AND EXISTS (
			SELECT 1 FROM expenses WHERE car_id = ?1 AND category = 'fuel' AND refund_of_expense_id IS NULL LIMIT 1 OFFSET 1
		) THEN `+maxTwo(
		`COALESCE((SELECT MAX(claimed_at) FROM missed_fuel_reminders WHERE user_id = u.id) + 259200, 0)`,
		`COALESCE((SELECT MAX(dismissed_until) FROM missed_fuel_reminders WHERE car_id = ?1), 0)`,
	)+` END,
		(SELECT claimed_at + 60 FROM monthly_report_deliveries WHERE car_id = ?1 AND report_month = ?3 AND telegram_message_id IS NULL),
		(u.notify_weekly_digest <> 0) AND `+weeklyDigestHasData+`,
		(u.notify_recommendations <> 0)
		FROM cars c JOIN users u ON u.id = c.user_id WHERE c.id = ?1 AND c.user_id = ?4`,
		job.Scope.CarID, now.Format(time.DateOnly), reportAt.AddDate(0, -1, 0).Format("2006-01"), job.Scope.UserID).
		Scan(&day, &pendingWarranty, &monthly, &fuelAfter, &reportRetry, &weekly, &recommendations)
	if err != nil {
		return time.Time{}, err
	}
	var next time.Time
	consider := func(at time.Time) {
		if next.IsZero() || at.Before(next) {
			next = at
		}
	}
	if day.Valid {
		at, err := time.ParseInLocation(time.DateOnly, day.String, now.Location())
		if err != nil {
			return time.Time{}, err
		}
		consider(at)
	}
	tomorrow := time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, now.Location())
	if pendingWarranty {
		consider(tomorrow)
	}
	if fuelAfter.Valid {
		if fuelAfter.Int64 > now.Unix() {
			consider(time.Unix(fuelAfter.Int64, 0))
		} else {
			consider(tomorrow)
		}
	}
	if monthly {
		if now.Before(reportAt) {
			consider(reportAt)
		} else {
			consider(reportAt.AddDate(0, 1, 0))
		}
		if reportRetry.Valid {
			consider(time.Unix(reportRetry.Int64, 0))
		}
	}
	if weekly {
		if now.Before(digestAt) {
			consider(digestAt)
		} else {
			consider(digestAt.AddDate(0, 0, 7))
		}
	}
	if recommendations {
		if now.Before(digestAt) {
			consider(digestAt)
		} else {
			consider(digestAt.AddDate(0, 0, 7))
		}
	}
	return next, nil
}
