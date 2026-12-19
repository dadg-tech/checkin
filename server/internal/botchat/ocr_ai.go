package botchat

import (
	"crypto/rand"
	"sync"
	"time"

	"checkin/server/internal/ai"
)

const (
	ocrAITTL      = 15 * time.Minute
	ocrAICapacity = 32
	refineWithAI  = "Уточнить через ИИ"
)

type ocrAIAction string

const (
	odometerAI      ocrAIAction = "odo_ai"
	odometerConfirm ocrAIAction = "odo_ok"
	receiptAI       ocrAIAction = "rcpt_ai"
)

type pendingOCRAI struct {
	action    ocrAIAction
	scope     ai.Scope
	chatID    int64
	expires   time.Time
	photo     []byte
	km        int64
	date      string
	text      string
	useVision bool
	previewID string
}

type ocrAICache struct {
	mu      sync.Mutex
	entries map[string]pendingOCRAI
}

func (s *chatSession) ocrAIButton(label string, entry pendingOCRAI) []InlineButton {
	cache := &s.ocrAI
	cache.mu.Lock()
	defer cache.mu.Unlock()

	now := s.clock()
	for token, pending := range cache.entries {
		if !now.Before(pending.expires) {
			delete(cache.entries, token)
		}
	}
	if len(cache.entries) >= ocrAICapacity {
		return nil
	}
	if cache.entries == nil {
		cache.entries = make(map[string]pendingOCRAI)
	}
	token := rand.Text()
	entry.scope, entry.chatID, entry.expires = s.aiScope(), s.state.ChatID, now.Add(ocrAITTL)
	cache.entries[token] = entry
	return []InlineButton{{Text: label, CallbackData: string(entry.action) + ":" + token}}
}

func (s *chatSession) takeOCRAI(action ocrAIAction, token string) (pendingOCRAI, bool) {
	cache := &s.ocrAI
	cache.mu.Lock()
	defer cache.mu.Unlock()

	entry, ok := cache.entries[token]
	if !ok || entry.action != action || entry.scope != s.aiScope() || entry.chatID != s.state.ChatID {
		return pendingOCRAI{}, false
	}
	delete(cache.entries, token)
	if !s.clock().Before(entry.expires) {
		return pendingOCRAI{}, false
	}
	return entry, true
}
