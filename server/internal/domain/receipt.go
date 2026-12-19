package domain

// ReceiptItem is a suggestion for review. An empty category is excluded by
// default. Personal distinguishes a known personal purchase from an unknown one.
type ReceiptItem struct {
	Name     string   `json:"name"`
	Amount   Kopecks  `json:"amountKopecks"`
	Category Category `json:"category,omitempty"`
	Personal bool     `json:"personal,omitempty"`
	LitersML *int64   `json:"litersMl,omitempty"`
}
