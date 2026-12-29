package reminders

import (
	"context"
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

type testAttempt struct{ intent ReminderIntent }

func (a testAttempt) Intent() ReminderIntent { return a.intent }

type deliverySpy struct {
	DeliveryStore[testAttempt]
	cancel           context.CancelFunc
	id               int64
	sendErr, saveErr error
	saved, retry     bool
	sentAt           string
}

func (s *deliverySpy) Dispatch(context.Context, Message) (int64, error) {
	s.cancel()
	return s.id, s.sendErr
}

func (s *deliverySpy) Rejected(error) bool { return true }

func (s *deliverySpy) FinishReminderBatch(ctx context.Context, _ domain.NotificationChannel, attempts []testAttempt, id int64, sentAt string, retry bool) error {
	s.saved = ctx.Err() == nil && len(attempts) == 1 && id == s.id
	s.sentAt, s.retry = sentAt, retry
	return s.saveErr
}

func TestDispatchPersistsOutcomeAfterCancellation(t *testing.T) {
	refused := errors.New("refused")
	failed := errors.New("commit failed")
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name                      string
		id                        int64
		sendErr, saveErr, wantErr error
		retry                     bool
		sent                      int
	}{
		{name: "ack", id: 123, sent: 1},
		{name: "missing ID", wantErr: ErrMissingMessageID},
		{name: "rejected", sendErr: refused, wantErr: refused, retry: true},
		{name: "ID prevents retry", id: 123, sendErr: refused, wantErr: refused},
		{name: "uncommitted ack", id: 123, saveErr: failed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			spy := &deliverySpy{cancel: cancel, id: tc.id, sendErr: tc.sendErr, saveErr: tc.saveErr}
			d := Delivery{Sender: spy, Check: Check{Clock: func() time.Time { return now }, InSendWindow: func(time.Time) bool { return true }}}
			intent := ReminderIntent{Scheduled: &domain.ScheduledReminder{ID: 1}}
			sent, sendErr, saveErr, _ := dispatchBatch(ctx, spy, d, Message{Intents: []ReminderIntent{intent}}, []testAttempt{{intent}})
			if sent != tc.sent || !errors.Is(sendErr, tc.wantErr) || !errors.Is(saveErr, tc.saveErr) {
				t.Fatalf("sent=%d sendErr=%v saveErr=%v", sent, sendErr, saveErr)
			}
			wantAt := ""
			if tc.wantErr == nil {
				wantAt = now.Format(time.RFC3339Nano)
			}
			if !spy.saved || spy.retry != tc.retry || spy.sentAt != wantAt {
				t.Fatalf("saved=%t retry=%t sentAt=%q", spy.saved, spy.retry, spy.sentAt)
			}
		})
	}
}
