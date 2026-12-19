package botchat

import (
	"context"
	"crypto/rand"
	"fmt"

	"checkin/server/internal/store"
)

func (s *chatSession) trackRetention(ctx context.Context, event, flow, target string) {
	s.store.RecordRetentionInteraction(ctx, s.user.ID, s.active.ID, event, flow, target, s.clock())
}

func expenseFlow(draft ParsedExpense, messageID int) string {
	if draft.AnalyticsID != "" {
		return draft.AnalyticsID
	}
	if messageID > 0 {
		return fmt.Sprintf("entry:%d", messageID)
	}
	return rand.Text()
}

func (s *chatSession) startExpenseTracking(ctx context.Context, flow string) context.Context {
	s.trackRetention(ctx, store.RetentionExpenseStarted, flow, "")
	return store.WithRetentionFlow(ctx, flow)
}
