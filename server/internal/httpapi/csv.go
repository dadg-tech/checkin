package httpapi

import (
	"bytes"
	_ "embed"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"

	"checkin/server/internal/domain"
)

const maxCSVBytes = 5 << 20 // 5 MB

const (
	csvCommentEncoding = "checkin_comment_v1"
	csvDetailsEncoding = "checkin_details_v1"
	csvCommentEscaped  = "escaped"
	csvTextPrefix      = "text: "
)

var (
	encodeCSVComment = strings.NewReplacer(`\`, `\\`, "\r", `\r`, "\x00", `\0`)
	decodeCSVComment = strings.NewReplacer(`\\`, `\`, `\r`, "\r", `\0`, "\x00")
)

func csvCommentNeedsTextPrefix(comment string) bool {
	for _, r := range comment {
		switch r {
		case '=', '+', '-', '@', '＝', '＋', '－', '＠', '\t', '\r', '\n':
			return true
		}
		// Spreadsheet software can consume an initial apostrophe on re-save.
		if r != '\'' && !unicode.IsSpace(r) && !unicode.IsControl(r) && !unicode.Is(unicode.Cf, r) {
			return false
		}
	}
	return false
}

func formatCSVDetail(text string) string {
	if strings.HasPrefix(text, csvTextPrefix) {
		return csvTextPrefix + encodeCSVComment.Replace(text)
	}
	value, _ := formatCSVComment(text)
	return value
}

func formatCSVComment(comment string) (string, string) {
	// A literal text prefix survives spreadsheet CSV rewrites. The versioned
	// column also makes CR and NUL lossless through CSV parsing.
	if csvCommentNeedsTextPrefix(comment) || strings.ContainsAny(comment, "\r\x00") {
		return csvTextPrefix + encodeCSVComment.Replace(comment), csvCommentEscaped
	}
	return comment, ""
}

//go:embed checkin-expenses-example.csv
var expensesCSVSample []byte

// Request parameters only select a sample. All bytes come from the static
// template and the same ISO code list used for validating ledger writes.
var ledgerCSVSamples = func() map[string][]byte {
	samples := make(map[string][]byte)
	for _, code := range domain.LedgerCurrencies() {
		samples[code] = []byte("date,category,amount_" + strings.ToLower(code) + ",liters,odometer_km,comment,is_full_tank,missed_previous\n2026-03-03,parking,12.50,,,,,\n2026-03-08,fuel,48.00,32,50000,,true,false\n")
	}
	return samples
}()

func expensesCSVExample(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="checkin-expenses-example.csv"`)
	w.Header().Set("Cache-Control", "no-cache")
	query := r.URL.Query()
	sample := ledgerCSVSamples[strings.ToUpper(query.Get("currency"))]
	if sample == nil || strings.EqualFold(query.Get("currency"), "RUB") {
		sample = expensesCSVSample
		if query.Get("lang") == "en" {
			sample = ledgerCSVSamples["RUB"]
		}
	}
	_, _ = w.Write(sample)
}

func (a *financeAPI) exportExpensesCSV(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	month, ok := requestMonth(w, r)
	if !ok {
		return
	}
	from := strings.TrimSpace(q.Get("from"))
	to := strings.TrimSpace(q.Get("to"))
	if from != "" {
		if err := domain.ValidateDate("from", from); err != nil {
			handleError(w, r, err)
			return
		}
	}
	if to != "" {
		if err := domain.ValidateDate("to", to); err != nil {
			handleError(w, r, err)
			return
		}
	}
	var category *domain.Category
	if catRaw := strings.TrimSpace(q.Get("category")); catRaw != "" {
		c := domain.Category(catRaw)
		if !c.Valid() {
			sendError(w, http.StatusBadRequest, "validation_error", "Выберите допустимую категорию.", "category")
			return
		}
		category = &c
	}

	items, err := carRequest(r).finance.ExpensesForExport(r.Context(), month, from, to, category)
	if err != nil {
		handleError(w, r, err)
		return
	}

	code, err := carRequest(r).finance.Currency(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	withFX := false
	for _, e := range items {
		if e.Exchange != nil {
			withFX = true
			break
		}
	}
	var buf bytes.Buffer
	writer := csv.NewWriter(&buf)
	header := []string{"date", "category", "amount_" + strings.ToLower(code), "liters", "odometer_km", "comment", "source", "is_full_tank", "missed_previous", csvCommentEncoding,
		"date_precision", "tank_status", "subcategory", "external_transaction_id", "line_items", "refund_of_expense_id", "refund_reason", "links", csvDetailsEncoding}
	if withFX {
		header = append(header, "exchange_currency", "exchange_amount_minor", "exchange_rate_micros")
	}
	_ = writer.Write(header)
	for _, e := range items {
		odo := ""
		if e.OdometerKm != nil {
			odo = strconv.FormatInt(*e.OdometerKm, 10)
		}
		comment, encoding := formatCSVComment(e.Comment)
		date := e.Date
		if e.DatePrecision == domain.DateMonth && len(date) >= 7 {
			date = date[:7]
		}
		tank := string(e.TankStatus)
		if tank == "" {
			if e.IsFullTank {
				tank = string(domain.TankFull)
			} else {
				tank = string(domain.TankPartial)
			}
		}
		external := ""
		if e.ExternalTransactionID != nil {
			external = *e.ExternalTransactionID
		}
		refundOf := ""
		if e.RefundOfExpenseID != nil {
			refundOf = strconv.FormatInt(*e.RefundOfExpenseID, 10)
		}
		lineItems := e.LineItems
		if lineItems == nil {
			lineItems = []domain.ExpenseLineItem{}
		}
		links := e.Links
		if links == nil {
			links = []domain.ExpenseLink{}
		}
		lineItemsJSON, _ := json.Marshal(lineItems)
		linksJSON, _ := json.Marshal(links)
		row := []string{
			date,
			string(e.Category),
			domain.FormatRublesCSV(e.Amount),
			domain.FormatLitersCSV(e.LitersML),
			odo,
			comment,
			string(e.Source),
			strconv.FormatBool(e.IsFullTank),
			strconv.FormatBool(e.MissedPrevious),
			encoding,
			string(e.DatePrecision),
			tank,
			formatCSVDetail(e.Subcategory),
			formatCSVDetail(external),
			string(lineItemsJSON),
			refundOf,
			formatCSVDetail(e.RefundReason),
			string(linksJSON),
			csvCommentEscaped,
		}
		if withFX {
			if x := e.Exchange; x != nil {
				row = append(row, x.Currency, strconv.FormatInt(x.AmountMinor, 10), strconv.FormatInt(x.RateMicros, 10))
			} else {
				row = append(row, "", "", "")
			}
		}
		_ = writer.Write(row)
	}
	writer.Flush()
	if err := writer.Error(); err != nil {
		internalError(w, r, err)
		return
	}

	filename := "checkin-expenses.csv"
	if month != "" {
		filename = fmt.Sprintf("checkin-expenses-%s.csv", month)
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
}

func readCSVFile(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, maxCSVBytes+(256<<10))

	var raw []byte
	var err error
	ct := strings.ToLower(r.Header.Get("Content-Type"))
	if strings.HasPrefix(ct, "multipart/form-data") {
		if err = r.ParseMultipartForm(maxCSVBytes); err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				sendError(w, http.StatusRequestEntityTooLarge, "csv_too_large", "Файл больше 5 МБ. Разделите таблицу на несколько файлов и загрузите по очереди.", "file")
			} else {
				sendError(w, http.StatusBadRequest, "invalid_csv", "Файл не получен. Выберите таблицу расходов и загрузите снова.", "file")
			}
			return nil, false
		}
		defer r.MultipartForm.RemoveAll()
		if len(r.MultipartForm.File["file"]) != 1 {
			sendError(w, http.StatusBadRequest, "invalid_csv", "Выберите один файл таблицы за раз.", "file")
			return nil, false
		}
		file, _, err := r.FormFile("file")
		if err != nil {
			sendError(w, http.StatusBadRequest, "invalid_csv", "Выберите файл таблицы для загрузки.", "file")
			return nil, false
		}
		defer file.Close()
		raw, err = io.ReadAll(io.LimitReader(file, maxCSVBytes+1))
		if err != nil {
			internalError(w, r, err)
			return nil, false
		}
	} else {
		raw, err = io.ReadAll(io.LimitReader(r.Body, maxCSVBytes+1))
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				sendError(w, http.StatusRequestEntityTooLarge, "csv_too_large", "Файл больше 5 МБ. Разделите таблицу на несколько файлов и загрузите по очереди.", "file")
			} else {
				sendError(w, http.StatusBadRequest, "invalid_csv", "Не удалось прочитать файл. Проверьте его и попробуйте загрузить снова.", "")
			}
			return nil, false
		}
	}

	if len(raw) > maxCSVBytes {
		sendError(w, http.StatusRequestEntityTooLarge, "csv_too_large", "Файл больше 5 МБ. Разделите таблицу на несколько файлов и загрузите по очереди.", "file")
		return nil, false
	}

	return raw, true
}

func (a *financeAPI) previewExpensesCSV(w http.ResponseWriter, r *http.Request) {
	a.reviewExpensesCSV(w, r, false)
}

func (a *financeAPI) confirmExpensesCSV(w http.ResponseWriter, r *http.Request) {
	a.reviewExpensesCSV(w, r, true)
}

func (a *financeAPI) reviewExpensesCSV(w http.ResponseWriter, r *http.Request, confirm bool) {
	raw, ok := readCSVFile(w, r)
	if !ok {
		return
	}
	var choice domain.CSVConfirmation
	if confirm {
		if r.MultipartForm == nil || len(r.MultipartForm.Value["confirmation"]) != 1 {
			sendError(w, http.StatusBadRequest, "invalid_csv", "Сначала проверьте файл и подтвердите импорт.", "confirmation")
			return
		}
		if !decodeJSONReader(w, strings.NewReader(r.MultipartForm.Value["confirmation"][0]), &choice) {
			return
		}
	}
	car := carRequest(r)
	file, err := parseCSVFile(raw, car.CarID)
	if err != nil {
		sendError(w, http.StatusBadRequest, "invalid_csv", err.Error(), "file")
		return
	}
	file.JournalTransfer = r.URL.Query().Get("mode") == "journal-transfer"
	w.Header().Set("Cache-Control", "no-store")
	if confirm {
		report, err := car.finance.ConfirmCSV(r.Context(), file, choice)
		if err != nil {
			handleError(w, r, err)
			return
		}
		sendJSON(w, http.StatusOK, report)
		return
	}
	preview, err := car.finance.PreviewCSV(r.Context(), file)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, preview)
}

func (a *financeAPI) importExpensesCSV(w http.ResponseWriter, r *http.Request) {
	raw, ok := readCSVFile(w, r)
	if !ok {
		return
	}
	skipDuplicates := r.URL.Query().Get("skipDuplicates") != "0"
	expenses, rowErrors, parseErr := ParseExpensesCSV(raw)
	if parseErr != nil {
		sendError(w, http.StatusBadRequest, "invalid_csv", parseErr.Error(), "file")
		return
	}
	if len(rowErrors) > 0 {
		msg := fmt.Sprintf("Ошибка в строке %d: %s", rowErrors[0].Row, rowErrors[0].Message)
		if len(rowErrors) > 1 {
			msg = fmt.Sprintf("Найдено ошибок: %d. Первая (строка %d): %s", len(rowErrors), rowErrors[0].Row, rowErrors[0].Message)
		}
		sendJSON(w, http.StatusBadRequest, struct {
			Error     errorDetail                `json:"error"`
			RowErrors []domain.CSVImportRowError `json:"rowErrors"`
		}{
			Error:     errorDetail{Code: "csv_import_error", Message: msg, Field: "file"},
			RowErrors: rowErrors,
		})
		return
	}
	if len(expenses) == 0 {
		sendError(w, http.StatusBadRequest, "invalid_csv", "В таблице нет строк с расходами. Добавьте хотя бы одну запись под заголовками.", "file")
		return
	}

	result, err := carRequest(r).finance.ImportExpenses(r.Context(), expenses, skipDuplicates)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, result)
}

func detectCSVDelimiter(raw []byte) rune {
	// A quoted column name may itself contain separators or line breaks.
	var semis, commas int
	quoted := false
header:
	for _, b := range raw {
		if b == '"' {
			quoted = !quoted
		} else if !quoted {
			switch b {
			case '\n':
				break header
			case ';':
				semis++
			case ',':
				commas++
			}
		}
	}
	if semis > commas {
		return ';'
	}
	return ','
}

func isEmptyCSVRow(row []string) bool {
	for _, c := range row {
		if strings.TrimSpace(c) != "" {
			return false
		}
	}
	return true
}

func cell(row []string, idx int) string {
	if idx < 0 || idx >= len(row) {
		return ""
	}
	return row[idx]
}

func parseCSVDate(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if _, err := domain.ParseMonth(s); err == nil {
		return s, nil
	}
	if err := domain.ValidateDate("date", s); err == nil {
		return s, nil
	}
	// Also accept DD.MM.YYYY from Russian spreadsheets.
	if t, err := time.Parse("02.01.2006", s); err == nil && t.Year() > 0 {
		return t.Format(time.DateOnly), nil
	}
	return "", errors.New("некорректная дата (ожидается ГГГГ-ММ, ГГГГ-ММ-ДД или ДД.ММ.ГГГГ)")
}

func parseCSVCategory(raw string) (domain.Category, bool) {
	s := strings.ToLower(strings.TrimSpace(raw))
	switch s {
	case "fuel", "топливо", "бензин", "заправка", "азс", "дт", "дизель", "газ":
		return domain.Fuel, true
	case "service", "сервис", "то", "ремонт", "то и ремонт", "обслуживание", "шиномонтаж":
		return domain.Service, true
	case "wash", "мойка", "автомойка":
		return domain.Wash, true
	case "parking", "парковка", "паркинг", "платная дорога", "платка":
		return domain.Parking, true
	case "insurance", "страховка", "осаго", "каско", "налог", "документы":
		return domain.Insurance, true
	case "tires", "tyres", "шины", "резина", "покрышки":
		return domain.TireExpense, true
	case "other", "другое", "прочее", "разное":
		return domain.Other, true
	}
	return "", false
}

func parseCSVAmount(raw string, inKopecks bool) (domain.Kopecks, error) {
	if inKopecks {
		v, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
		if err != nil || v <= 0 {
			return 0, errors.New("invalid kopecks")
		}
		return domain.Kopecks(v), nil
	}
	return domain.ParseRublesToKopecks(raw)
}

func parseCSVLiters(raw string) (*int64, error) {
	s := strings.TrimSpace(strings.ReplaceAll(raw, ",", "."))
	s = strings.TrimSuffix(strings.ToLower(s), "л")
	s = strings.TrimSpace(s)
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return nil, err
	}
	return domain.Milliliters(&v)
}
