package domain

type CSVColumn struct {
	Header string `json:"header"`
	Label  string `json:"label"` // Empty for an unrecognized header.
}

type CSVFile struct {
	Digest          [32]byte
	Columns         []CSVColumn
	HeaderErrors    []string
	NeedsUnits      bool
	JournalTransfer bool
	Rows            []CSVRecord
}

type CSVRecord struct {
	Row     int
	Expense Expense
	Error   *CSVImportRowError
}

// The same fields as the original CSV duplicate check. Zero means absent
// for the two optional measurements, which must be positive when supplied.
type CSVValues struct {
	Date                  string        `json:"date"`
	Category              Category      `json:"category"`
	Amount                Kopecks       `json:"amountKopecks"`
	LitersML              int64         `json:"litersMl,omitempty"`
	OdometerKm            int64         `json:"odometerKm,omitempty"`
	Comment               string        `json:"comment"`
	IsFullTank            bool          `json:"isFullTank"`
	MissedPrevious        bool          `json:"missedPrevious"`
	DatePrecision         DatePrecision `json:"datePrecision,omitempty"`
	TankStatus            TankStatus    `json:"tankStatus,omitempty"`
	Subcategory           string        `json:"subcategory,omitempty"`
	ExternalTransactionID string        `json:"externalTransactionId,omitempty"`
	RefundOfExpenseID     int64         `json:"refundOfExpenseId,omitempty"`
	RefundReason          string        `json:"refundReason,omitempty"`
}

type JournalDifference string

const (
	JournalExchangeDifference  JournalDifference = "exchange"
	JournalLineItemsDifference JournalDifference = "lineItems"
	JournalMetadataDifference  JournalDifference = "metadata"
)

type CSVPreviewRow struct {
	Row                int                 `json:"row"`
	Status             string              `json:"status"`
	Values             *CSVValues          `json:"values,omitempty"`
	Error              *CSVImportRowError  `json:"error,omitempty"`
	MatchRow           int                 `json:"matchRow,omitempty"` // absent for journal matches
	Match              *CSVValues          `json:"match,omitempty"`
	JournalDifferences []JournalDifference `json:"journalDifferences,omitempty"`
	Reconciled         bool                `json:"reconciled,omitempty"`
}

type CSVPreview struct {
	CarID        CarID           `json:"carId"`
	Token        string          `json:"token"`
	Columns      []CSVColumn     `json:"columns"`
	HeaderErrors []string        `json:"headerErrors"`
	NeedsUnits   bool            `json:"needsUnits"`
	Total        int             `json:"total"`
	From         string          `json:"from"`
	To           string          `json:"to"`
	Ready        int             `json:"ready"`
	TotalKopecks Kopecks         `json:"totalKopecks"`
	Duplicates   int             `json:"duplicates"`
	Possible     int             `json:"possible"`
	Invalid      int             `json:"invalid"`
	Reconciled   []string        `json:"reconciledMonths"`
	Rows         []CSVPreviewRow `json:"rows"`
}

type CSVConfirmation struct {
	Token                string         `json:"token"`
	Decisions            map[int]string `json:"decisions"`
	UnitsConfirmed       bool           `json:"unitsConfirmed"`
	RemoveReconciliation bool           `json:"removeReconciliation"`
}

type CSVReport struct {
	CSVImportResult
	Invalid      int     `json:"invalid"`
	TotalKopecks Kopecks `json:"totalKopecks"`
	LastMonth    string  `json:"lastMonth"`
	Replayed     bool    `json:"replayed"`
}
