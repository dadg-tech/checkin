package domain

const MaxAttachmentBytes = 10 << 20 // 10 MB

type Attachment struct {
	ID           int64  `json:"id"`
	ExpenseID    *int64 `json:"expenseId"`
	ServiceLogID *int64 `json:"serviceLogId"`
	FilePath     string `json:"-"`
	OriginalName string `json:"originalName"`
	ContentType  string `json:"contentType"`
	SizeBytes    int64  `json:"sizeBytes"`
	CreatedAt    string `json:"createdAt"`
	FileDigest   []byte `json:"-"`
}

func ValidAttachmentContentType(contentType string) bool {
	switch contentType {
	case "image/jpeg", "image/png", "image/webp", "application/pdf":
		return true
	}
	return false
}
