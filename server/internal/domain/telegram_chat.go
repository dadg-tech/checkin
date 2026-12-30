package domain

type TelegramChatMode string

const (
	ChatModeIdle            TelegramChatMode = "idle"
	ChatModeClarifyExpense  TelegramChatMode = "clarify_expense"
	ChatModePendingPhoto    TelegramChatMode = "pending_photo"
	ChatModeConfirmTemplate TelegramChatMode = "confirm_template"
)

type TelegramChatState struct {
	ChatID             int64
	UserID             UserID
	ActiveCarID        CarID
	MenuConfiguredAt   *string
	Mode               TelegramChatMode
	DraftJSON          string
	PendingFilePath    *string
	PendingFileName    *string
	PendingContentType *string
	PendingSizeBytes   *int64
	LastExpenseID      *int64
	LastAttachmentID   *int64
	LastIntakeBatchID  *int64
	UpdatedAt          string
}

func (s TelegramChatState) WithoutDraft() TelegramChatState {
	s.Mode, s.DraftJSON = ChatModeIdle, "{}"
	s.PendingFilePath, s.PendingFileName, s.PendingContentType, s.PendingSizeBytes = nil, nil, nil, nil
	return s
}
