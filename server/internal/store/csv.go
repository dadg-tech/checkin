package store

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"checkin/server/internal/domain"
)

var ErrCSVChanged = errors.New("CSV preview changed")

func (s *ExpenseRepo) ImportExpenses(ctx context.Context, items []domain.Expense, skipDuplicates bool) (domain.CSVImportResult, error) {
	var result domain.CSVImportResult
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return result, err
	}
	defer tx.Rollback()

	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return result, err
	}
	base, err := s.currency(ctx, tx)
	if err != nil {
		return result, err
	}
	for _, e := range items {
		if domain.LedgerCurrency(e.LedgerCurrency) != base {
			return result, &domain.ValidationError{Field: "ledgerCurrency", Message: "Валюта операции не совпадает с валютой автомобиля."}
		}
	}
	if skipDuplicates {
		records := make([]domain.CSVRecord, len(items))
		for i, e := range items {
			records[i] = domain.CSVRecord{Row: i + 1, Expense: e}
		}
		index, err := csvIndex(ctx, tx, s.isPG(), s.scope.CarID, records, 0)
		if err != nil {
			return result, err
		}
		items = nil
		for _, record := range records {
			if index.classify(record).Status == "duplicate" {
				result.Skipped++
				continue
			}
			items = append(items, record.Expense)
		}
	}
	if err = s.insertCSVExpenses(ctx, tx, items); err != nil {
		return result, err
	}
	result.Imported = len(items)
	return result, tx.Commit()
}

func (s *ExpenseRepo) insertCSVExpenses(ctx context.Context, tx *sql.Tx, items []domain.Expense) error {
	ctx = withImportWebhooks(ctx)
	batch := expenseBatch{tx: tx, car: s.carCore}
	for _, e := range items {
		if _, err := batch.insert(ctx, e, ""); err != nil {
			return err
		}
	}
	return batch.reconcile(ctx)
}

type csvPayment struct {
	date   string
	amount domain.Kopecks
}

type csvMatch struct {
	values domain.CSVValues
	row    int          // 0 for an existing journal entry
	exact  *csvExactKey // set only for an owner-authored journal match
}

type csvExactKey struct {
	exchange domain.ExpenseExchange
	values   domain.CSVValues
	source   domain.EntrySource
	items    string
	links    string
}

func csvKey(e domain.Expense, v domain.CSVValues) csvExactKey {
	key := csvExactKey{values: v}
	if e.Exchange != nil {
		key.exchange = *e.Exchange
	}
	if v.ExternalTransactionID != "" {
		key.source = e.Source
	}
	if len(e.LineItems) > 0 {
		key.items, _ = encodeExpenseLineItems(e.LineItems)
	}
	if len(e.Links) > 0 {
		links := slices.Clone(e.Links)
		slices.SortFunc(links, func(a, b domain.ExpenseLink) int {
			return cmp.Or(cmp.Compare(a.Type, b.Type), cmp.Compare(a.TargetType, b.TargetType),
				cmp.Compare(a.TargetID, b.TargetID), cmp.Compare(a.TargetKey, b.TargetKey))
		})
		data, _ := json.Marshal(links)
		key.links = string(data)
	}
	return key
}

type csvMatchIndex struct {
	exact       map[csvExactKey]int
	possible    map[csvPayment]csvMatch
	ownerCounts map[csvExactKey]int
}

func csvValues(e domain.Expense) domain.CSVValues {
	if e.DatePrecision == "" {
		e.DatePrecision = domain.DateDay
	}
	if e.TankStatus == "" {
		e.TankStatus = domain.TankFull
		if e.Category == domain.Fuel && !e.IsFullTank {
			e.TankStatus = domain.TankPartial
		}
	}
	if e.Category != domain.Fuel {
		e.IsFullTank = true
	}
	v := domain.CSVValues{Date: e.Date, Category: e.Category, Amount: e.Amount, Comment: e.Comment,
		IsFullTank: e.IsFullTank, MissedPrevious: e.MissedPrevious,
		DatePrecision: e.DatePrecision, TankStatus: e.TankStatus, Subcategory: e.Subcategory,
		RefundReason: e.RefundReason}
	if e.LitersML != nil {
		v.LitersML = *e.LitersML
	}
	if e.OdometerKm != nil {
		v.OdometerKm = *e.OdometerKm
	}
	if e.ExternalTransactionID != nil {
		v.ExternalTransactionID = *e.ExternalTransactionID
	}
	if e.RefundOfExpenseID != nil {
		v.RefundOfExpenseID = *e.RefundOfExpenseID
	}
	return v
}

// Index the same fields for the journal and the file. Keep only the keys
// needed by this upload, even for cars with a long history.
func csvIndex(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, records []domain.CSVRecord, ownerID domain.UserID) (csvMatchIndex, error) {
	index := csvMatchIndex{exact: make(map[csvExactKey]int), possible: make(map[csvPayment]csvMatch)}
	if ownerID != 0 {
		index.ownerCounts = make(map[csvExactKey]int)
	}
	var from, to string
	for _, r := range records {
		if r.Error != nil {
			continue
		}
		e := r.Expense
		if from == "" || e.Date < from {
			from = e.Date
		}
		to = max(to, e.Date)
		index.possible[csvPayment{e.Date, e.Amount}] = csvMatch{}
	}
	if from == "" {
		return index, nil
	}
	query := `SELECT ` + expenseCols(pg) + ` FROM expenses WHERE car_id = ? AND entry_date BETWEEN ? AND ?`
	args := []any{carID, from, to}
	if ownerID != 0 {
		query += ` AND created_by_user_id = ?`
		args = append(args, ownerID)
	}
	rows, err := tx.QueryContext(ctx, query+` ORDER BY entry_date, id`, args...)
	if err != nil {
		return index, err
	}
	defer rows.Close()
	for rows.Next() {
		e, err := scanExpense(rows)
		if err != nil {
			return index, err
		}
		v := csvValues(e)
		key := csvPayment{v.Date, v.Amount}
		if _, ok := index.possible[key]; ok {
			exact := csvKey(e, v)
			if index.ownerCounts != nil {
				exact.source = e.Source
				index.ownerCounts[exact]++
				index.possible[key] = csvMatch{values: v, exact: &exact}
			} else {
				index.exact[exact] = 0
				index.possible[key] = csvMatch{values: v}
			}
		}
	}
	return index, rows.Err()
}

func (index csvMatchIndex) classify(r domain.CSVRecord) domain.CSVPreviewRow {
	row := domain.CSVPreviewRow{Row: r.Row, Error: r.Error}
	if row.Error != nil {
		row.Status = "invalid"
		return row
	}
	v := csvValues(r.Expense)
	row.Values = &v
	exact := csvKey(r.Expense, v)
	key := csvPayment{v.Date, v.Amount}
	if index.ownerCounts != nil {
		// Each destination record covers at most one source occurrence. File
		// rows never become matches for later rows in the same transfer.
		exact.source = r.Expense.Source
		if index.ownerCounts[exact] > 0 {
			index.ownerCounts[exact]--
			row.Status = "duplicate"
		} else if m := index.possible[key]; m.exact != nil {
			match := m.values
			match.ExternalTransactionID, match.RefundOfExpenseID, match.RefundReason = "", 0, ""
			row.Status, row.Match = "possible", &match
			row.JournalDifferences = journalDifferences(exact, *m.exact)
		} else {
			row.Status = "ready"
		}
		return row
	}
	if first, found := index.exact[exact]; found {
		row.Status, row.MatchRow = "duplicate", first
		return row
	}
	index.exact[exact] = r.Row
	if m := index.possible[key]; m.values.Date != "" {
		row.Status, row.Match, row.MatchRow = "possible", &m.values, m.row
	} else {
		row.Status = "ready"
		index.possible[key] = csvMatch{values: v, row: r.Row}
	}
	return row
}

func journalDifferences(file, saved csvExactKey) []domain.JournalDifference {
	var differences []domain.JournalDifference
	if file.exchange != saved.exchange {
		differences = append(differences, domain.JournalExchangeDifference)
	}
	if file.items != saved.items {
		differences = append(differences, domain.JournalLineItemsDifference)
	}
	if file.source != saved.source || file.links != saved.links ||
		file.values.ExternalTransactionID != saved.values.ExternalTransactionID ||
		file.values.RefundOfExpenseID != saved.values.RefundOfExpenseID ||
		file.values.RefundReason != saved.values.RefundReason {
		differences = append(differences, domain.JournalMetadataDifference)
	}
	return differences
}

type csvMonth struct {
	Revision int64
	BatchID  int64
}

func csvMonths(ctx context.Context, tx *sql.Tx, carID domain.CarID, records []domain.CSVRecord) (map[string]csvMonth, error) {
	months := make(map[string]csvMonth)
	for _, record := range records {
		if record.Error == nil {
			months[record.Expense.Date[:7]] = csvMonth{}
		}
	}
	rows, err := tx.QueryContext(ctx, "SELECT month, revision, COALESCE(batch_id,0) FROM bank_months WHERE car_id = ?", carID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var month string
		var m csvMonth
		if err := rows.Scan(&month, &m.Revision, &m.BatchID); err != nil {
			return nil, err
		}
		if _, ok := months[month]; ok {
			months[month] = m
		}
	}
	return months, rows.Err()
}

// bank_months revisions cover all journal writers, including Telegram,
// family edits and deletes. The batch also changes for a mark-only review.
func (s *ExpenseRepo) reviewCSV(ctx context.Context, tx *sql.Tx, file domain.CSVFile) (domain.CSVPreview, error) {
	p := domain.CSVPreview{CarID: s.scope.CarID, Columns: file.Columns, HeaderErrors: file.HeaderErrors, NeedsUnits: file.NeedsUnits,
		Total: len(file.Rows), Reconciled: []string{}, Rows: []domain.CSVPreviewRow{}}
	if len(p.HeaderErrors) != 0 {
		p.Invalid = p.Total
		return p, nil
	}
	base, err := s.currency(ctx, tx)
	if err != nil {
		return p, err
	}
	for _, r := range file.Rows {
		if r.Error == nil && domain.LedgerCurrency(r.Expense.LedgerCurrency) != base {
			p.HeaderErrors = append(p.HeaderErrors, "Валюта файла не совпадает с валютой автомобиля. Требуется amount_"+strings.ToLower(base)+".")
			p.Invalid = p.Total
			return p, nil
		}
	}
	months, err := csvMonths(ctx, tx, p.CarID, file.Rows)
	if err != nil {
		return p, err
	}
	var ownerID domain.UserID
	tokenVersion := "csv-v1"
	if file.JournalTransfer {
		ownerID = s.scope.UserID
		tokenVersion = "csv-journal-transfer-v1"
	}
	index, err := csvIndex(ctx, tx, s.isPG(), p.CarID, file.Rows, ownerID)
	if err != nil {
		return p, err
	}
	marked := make(map[string]bool)
	for _, record := range file.Rows {
		row := index.classify(record)
		if row.Values != nil {
			date := row.Values.Date
			if p.From == "" || date < p.From {
				p.From = date
			}
			p.To = max(p.To, date)
			row.Reconciled = months[date[:7]].BatchID != 0
		}
		switch row.Status {
		case "invalid":
			p.Invalid++
		case "duplicate":
			p.Duplicates++
		case "possible":
			p.Possible++
		case "ready":
			p.Ready++
			p.TotalKopecks += row.Values.Amount
			if row.Reconciled {
				marked[row.Values.Date[:7]] = true
			}
		}
		p.Rows = append(p.Rows, row)
	}
	for month := range marked {
		p.Reconciled = append(p.Reconciled, month)
	}
	slices.Sort(p.Reconciled)
	hash := sha256.New()
	if err := json.NewEncoder(hash).Encode([]any{tokenVersion, file.Digest, s.scope.ActorID, p.CarID, months, p.Rows}); err != nil {
		return p, err
	}
	p.Token = hex.EncodeToString(hash.Sum(nil))
	return p, nil
}

func (s *ExpenseRepo) PreviewCSV(ctx context.Context, file domain.CSVFile) (domain.CSVPreview, error) {
	if file.JournalTransfer {
		if err := s.requireOwner(ctx); err != nil {
			return domain.CSVPreview{}, err
		}
	}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.CSVPreview{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.CSVPreview{}, err
	}
	p, err := s.reviewCSV(ctx, tx, file)
	if err != nil {
		return p, err
	}
	// Always send the first eight records and every row needing attention.
	sample := p.Rows[:0]
	for i, row := range p.Rows {
		if i < 8 || row.Status != "ready" {
			sample = append(sample, row)
		}
	}
	p.Rows = sample
	return p, nil
}

func (s *ExpenseRepo) ConfirmCSV(ctx context.Context, file domain.CSVFile, choice domain.CSVConfirmation) (domain.CSVReport, error) {
	var report domain.CSVReport
	if file.JournalTransfer {
		if err := s.requireOwner(ctx); err != nil {
			return report, err
		}
	}
	if len(choice.Token) != sha256.Size*2 {
		return report, &domain.ValidationError{Field: "token", Message: "Сначала проверьте CSV-файл."}
	}
	request := []any{file.Digest, s.scope.ActorID, choice}
	if file.JournalTransfer {
		request = append(request, "journal-transfer")
	}
	data, err := json.Marshal(request)
	if err != nil {
		return report, err
	}
	digest := sha256.Sum256(data)
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return report, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return report, err
	}
	// An identical retry can arrive after the transaction committed and
	// invalidated its own preview. Never apply the same confirmation twice.
	var matches bool
	err = tx.QueryRowContext(ctx, `
		SELECT request_digest = ?, imported, skipped, invalid, total_kopecks, last_month
		FROM csv_imports WHERE car_id = ? AND preview_token = ?`, digest[:], s.scope.CarID, choice.Token).
		Scan(&matches, &report.Imported, &report.Skipped, &report.Invalid, &report.TotalKopecks, &report.LastMonth)
	if err == nil {
		if !matches {
			return domain.CSVReport{}, ErrCSVChanged
		}
		report.Replayed = true
		return report, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return report, err
	}
	p, err := s.reviewCSV(ctx, tx, file)
	if err != nil {
		return report, err
	}
	if p.Token != choice.Token {
		return report, ErrCSVChanged
	}
	items, report, err := selectCSVExpenses(file, p, choice)
	if err != nil {
		return report, err
	}
	if err = s.insertCSVExpenses(ctx, tx, items); err != nil {
		return report, err
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO csv_imports (car_id, preview_token, request_digest, imported, skipped, invalid, total_kopecks, last_month)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, s.scope.CarID, choice.Token, digest[:], report.Imported, report.Skipped, report.Invalid, report.TotalKopecks, report.LastMonth)
	if err != nil {
		return report, err
	}
	return report, tx.Commit()
}

func selectCSVExpenses(file domain.CSVFile, p domain.CSVPreview, choice domain.CSVConfirmation) ([]domain.Expense, domain.CSVReport, error) {
	report := domain.CSVReport{Invalid: p.Invalid}
	if p.NeedsUnits && !choice.UnitsConfirmed {
		return nil, report, &domain.ValidationError{Field: "unitsConfirmed", Message: "Подтвердите рубли, километры и литры в файле."}
	}
	missing := &domain.ValidationError{Field: "decisions", Message: "Выберите, что делать с каждым возможным совпадением."}
	if len(choice.Decisions) != p.Possible {
		return nil, report, missing
	}
	var items []domain.Expense
	for i, row := range p.Rows {
		switch row.Status {
		case "invalid":
			continue
		case "duplicate":
			report.Skipped++
			continue
		case "possible":
			decision := choice.Decisions[row.Row]
			if decision != "include" && decision != "skip" {
				return nil, report, missing
			}
			if decision == "skip" {
				report.Skipped++
				continue
			}
		}
		if row.Reconciled && !choice.RemoveReconciliation {
			return nil, report, &domain.ValidationError{Field: "removeReconciliation", Message: "Подтвердите снятие отметки о сверке."}
		}
		e := file.Rows[i].Expense
		items = append(items, e)
		report.TotalKopecks += e.Amount
		report.LastMonth = max(report.LastMonth, e.Date[:7])
	}
	if len(items) == 0 {
		return nil, report, &domain.ValidationError{Field: "file", Message: "Нет новых записей для импорта."}
	}
	report.Imported = len(items)
	return items, report, nil
}
