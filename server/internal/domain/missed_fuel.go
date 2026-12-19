package domain

import "encoding/json"

// The pending amount belongs to the car named in the notification, which may
// differ from the one selected in the chat.
type MissedFuelDraft struct {
	ReminderID      int64 `json:"missedFuelId"`
	CarID           CarID `json:"missedFuelCarId"`
	PromptMessageID int   `json:"promptMessageId"`
}

func (s TelegramChatState) MissedFuelDraft() (MissedFuelDraft, bool) {
	var draft MissedFuelDraft
	if s.Mode != ChatModeClarifyExpense || json.Unmarshal([]byte(s.DraftJSON), &draft) != nil {
		return draft, false
	}
	return draft, draft.ReminderID > 0 && draft.CarID > 0
}
