package httpapi

import (
	"bytes"
	"crypto/sha256"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"checkin/server/internal/domain"
)

const (
	maxCSVRows    = 10_000
	maxCSVColumns = 128
)

// Keep the one-step API atomic and compatible with older exports. The
// interactive endpoints additionally require unambiguous columns and units.
func ParseExpensesCSV(raw []byte) ([]domain.Expense, []domain.CSVImportRowError, error) {
	file, err := parseCSVFile(raw, 0)
	if err != nil {
		return nil, nil, err
	}
	if len(file.HeaderErrors) > 0 {
		return nil, nil, errors.New(strings.Join(file.HeaderErrors, " "))
	}
	var expenses []domain.Expense
	var issues []domain.CSVImportRowError
	for _, row := range file.Rows {
		if row.Error != nil {
			issues = append(issues, *row.Error)
		} else {
			expenses = append(expenses, row.Expense)
		}
	}
	return expenses, issues, nil
}

func parseCSVFile(raw []byte, carID domain.CarID) (domain.CSVFile, error) {
	strict := carID != 0
	file := domain.CSVFile{Digest: sha256.Sum256(raw), HeaderErrors: []string{}}
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	if !strict {
		raw = bytes.TrimSpace(raw)
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return file, errors.New("Таблица пустая. Добавьте строку с заголовками и хотя бы один расход.")
	}
	if strict && (!utf8.Valid(raw) || bytes.IndexByte(raw, 0) >= 0) {
		return file, errors.New("Не удалось прочитать текст в файле. В Excel сохраните таблицу как «CSV UTF-8» или скачайте её из Google Таблиц в формате CSV. Затем загрузите файл снова.")
	}
	reader := csv.NewReader(bytes.NewReader(raw))
	reader.Comma = detectCSVDelimiter(bytes.TrimSpace(raw))
	reader.FieldsPerRecord = -1
	reader.LazyQuotes = !strict
	reader.ReuseRecord = true
	header, err := reader.Read()
	if err != nil || len(header) == 0 {
		return file, errors.New("Не удалось прочитать заголовки. Сравните первую строку с образцом таблицы.")
	}
	if strict && len(header) > maxCSVColumns {
		return file, errors.New("В таблице больше 128 колонок. Оставьте только нужные столбцы и загрузите файл снова.")
	}
	cols := mapCSVHeaders(header, &file, strict)
	for {
		row, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			var parseError *csv.ParseError
			if errors.As(err, &parseError) {
				return file, fmt.Errorf("Строка %d не прочиталась. Проверьте кавычки и разделители в этой строке.", parseError.StartLine)
			}
			return file, errors.New("Не удалось прочитать файл как таблицу. Сохраните его заново и повторите загрузку.")
		}
		if strict && len(row) > maxCSVColumns {
			line, _ := reader.FieldPos(0)
			return file, fmt.Errorf("В строке %d больше 128 колонок. Проверьте лишние разделители в этой строке.", line)
		}
		if isEmptyCSVRow(row) {
			continue
		}
		if strict && len(file.Rows) >= maxCSVRows {
			return file, errors.New("В файле больше 10 000 записей. Разделите таблицу на несколько файлов с заголовками.")
		}
		line, _ := reader.FieldPos(0)
		record := domain.CSVRecord{Row: line}
		if len(file.HeaderErrors) == 0 {
			record = cols.parseRow(row, line, carID)
		}
		file.Rows = append(file.Rows, record)
	}
	if len(file.Rows) == 0 && len(file.HeaderErrors) == 0 {
		return file, errors.New("Под заголовками нет расходов. Добавьте хотя бы одну запись.")
	}
	return file, nil
}

type csvColumns struct {
	ledger                                                                                     string
	fxCode, fxMinor, fxRate                                                                    int
	date, category, amount, liters, odometer, comment, source, isFullTank, missedPrevious      int
	car, currency, distanceUnit, volumeUnit                                                    int
	commentEncoding, detailsEncoding                                                           int
	datePrecision, tankStatus, subcategory, external, lineItems, refundID, refundReason, links int
	amountInKopecks                                                                            bool
	count                                                                                      int
}

// Unknown metadata can be ignored, but an unsupported unit in a header
// must never silently discard the measurements or change their meaning.
var unitHeader = regexp.MustCompile(
	`(^|[^\pL])(mi|miles?|миль|мили|милях|gal|gallons?|галлон[а-я]*|usd|eur|gbp|kzt|byn|uah|units?|единиц[а-я]*)([^\pL]|$)` +
		`|[€$£₸₴]|units?$|currency|валют[а-я]*` +
		`|^(amount|sum|сумма|пробег|mileage|odometer|odo|volume|liters|объ[её]м|литры)[^\pL]`)

func mapCSVHeaders(header []string, file *domain.CSVFile, strict bool) csvColumns {
	c := csvColumns{ledger: "RUB", fxCode: -1, fxMinor: -1, fxRate: -1, date: -1, category: -1, amount: -1, liters: -1, odometer: -1, comment: -1, source: -1,
		isFullTank: -1, missedPrevious: -1, car: -1, currency: -1, distanceUnit: -1, volumeUnit: -1,
		commentEncoding: -1, detailsEncoding: -1, datePrecision: -1, tankStatus: -1, subcategory: -1, external: -1,
		lineItems: -1, refundID: -1, refundReason: -1, links: -1, count: len(header)}
	for i, raw := range header {
		column := domain.CSVColumn{Header: strings.TrimSpace(raw)}
		key := strings.ToLower(column.Header)
		if strings.HasPrefix(key, "amount_") && key != "amount_kopecks" {
			code := strings.ToUpper(strings.TrimPrefix(key, "amount_"))
			if !domain.SupportedCurrency(code) {
				file.HeaderErrors = append(file.HeaderErrors, "Unsupported currency: "+column.Header)
			} else {
				c.ledger = code
				key = "amount_rub"
			}
		}
		var dest *int
		switch key {
		case "date", "entry_date", "дата":
			dest, column.Label = &c.date, "Дата расхода"
		case "category", "категория":
			dest, column.Label = &c.category, "Категория"
		case "exchange_currency":
			dest, column.Label = &c.fxCode, "Exchange currency"
		case "exchange_amount_minor":
			dest, column.Label = &c.fxMinor, "Original minor units"
		case "exchange_rate_micros":
			dest, column.Label = &c.fxRate, "Exchange rate (millionths)"
		case "amount_rub", "amount", "sum", "сумма", "сумма_руб", "руб":
			dest, column.Label = &c.amount, "Сумма, "+c.ledger
			c.amountInKopecks = false
			file.NeedsUnits = file.NeedsUnits || key == "amount" || key == "sum" || key == "сумма"
		case "amount_kopecks", "копейки":
			if strict || c.amount == -1 || c.ledger != "RUB" {
				dest, column.Label = &c.amount, "Сумма, коп."
				c.amountInKopecks = true
			}
		case "liters", "литры", "л", "volume":
			if strict || key != "volume" {
				dest, column.Label = &c.liters, "Объём, л"
				file.NeedsUnits = file.NeedsUnits || key == "volume"
			}
		case "odometer_km", "odometer", "mileage", "пробег", "пробег_км":
			dest, column.Label = &c.odometer, "Пробег, км"
			file.NeedsUnits = file.NeedsUnits || !strings.HasSuffix(key, "_km") && !strings.HasSuffix(key, "_км")
		case "comment", "notes", "note", "комментарий", "заметка":
			dest, column.Label = &c.comment, "Описание"
		case csvDetailsEncoding:
			dest = &c.detailsEncoding
		case csvCommentEncoding:
			dest = &c.commentEncoding
		case "source", "источник":
			dest, column.Label = &c.source, "Источник"
		case "is_full_tank", "полный_бак", "полный бак":
			dest, column.Label = &c.isFullTank, "Полный бак"
		case "missed_previous", "пропуск_заправки", "пропуск заправки":
			dest, column.Label = &c.missedPrevious, "Пропуск заправки"
		case "date_precision", "dateprecision", "точность_даты":
			dest, column.Label = &c.datePrecision, "Точность даты"
		case "tank_status", "tankstatus", "состояние_бака":
			dest, column.Label = &c.tankStatus, "Состояние бака"
		case "subcategory", "подкатегория":
			dest, column.Label = &c.subcategory, "Подкатегория"
		case "external_transaction_id", "externaltransactionid", "id_операции":
			dest, column.Label = &c.external, "ID операции"
		case "line_items", "lineitems", "позиции":
			dest, column.Label = &c.lineItems, "Позиции"
		case "refund_of_expense_id", "refundofexpenseid":
			dest, column.Label = &c.refundID, "Исходный расход"
		case "refund_reason", "refundreason", "причина_возврата":
			dest, column.Label = &c.refundReason, "Причина возврата"
		case "links", "связи":
			dest, column.Label = &c.links, "Связи"
		case "car_id", "carid", "car id", "vehicle_id", "vehicleid", "vehicle id":
			dest, column.Label = &c.car, "Номер машины в Чек-ине"
		case "currency", "currency_code", "currencycode", "currency code", "валюта", "код валюты":
			dest, column.Label = &c.currency, "Валюта"
		case "distance_unit", "distanceunit", "dist_unit", "distunit", "mileage_unit", "mileageunit", "odometer_unit", "odometerunit", "единица пробега":
			dest, column.Label = &c.distanceUnit, "Единица пробега"
		case "volume_unit", "volumeunit", "fuel_unit", "fuelunit", "единица объёма", "единица объема":
			dest, column.Label = &c.volumeUnit, "Единица объёма"
		case "car", "car_name", "carname", "vehicle", "vehicle_name", "vehiclename", "авто", "автомобиль", "машина":
			if strict {
				file.HeaderErrors = append(file.HeaderErrors, "Оставьте расходы одной машины и уберите колонку с её названием.")
			}
		default:
			if strict && unitHeader.MatchString(key) {
				file.HeaderErrors = append(file.HeaderErrors, fmt.Sprintf("Колонка «%s» содержит неизвестную валюту или единицу. Подготовьте данные в валюте машины, километрах и литрах по образцу.", column.Header))
			}
		}
		if dest != nil {
			if *dest != -1 && (strict || dest == &c.amount || dest == &c.fxCode || dest == &c.fxMinor || dest == &c.fxRate || dest == &c.currency) {
				file.HeaderErrors = append(file.HeaderErrors, "Оставьте одну колонку для поля «"+column.Label+"».")
			}
			*dest = i
		}
		file.Columns = append(file.Columns, column)
	}
	if (c.fxCode >= 0 || c.fxMinor >= 0 || c.fxRate >= 0) && (c.fxCode < 0 || c.fxMinor < 0 || c.fxRate < 0) {
		file.HeaderErrors = append(file.HeaderErrors, "Include all three exchange columns.")
	}
	for _, req := range []struct {
		idx  int
		name string
	}{{c.date, "«Дата»"}, {c.category, "«Категория»"}, {c.amount, "«amount_<ISO>»"}} {
		if req.idx == -1 {
			file.HeaderErrors = append(file.HeaderErrors, "Добавьте или переименуйте колонку "+req.name+".")
		}
	}
	return c
}

var decimalLiters = regexp.MustCompile(`^[0-9]+([.,][0-9]{1,3})?\s*[лЛ]?$`)

func (c csvColumns) parseRow(row []string, line int, carID domain.CarID) domain.CSVRecord {
	strict := carID != 0
	fail := func(field, message string) domain.CSVRecord {
		return domain.CSVRecord{Row: line, Error: &domain.CSVImportRowError{Row: line, Field: field, Message: message}}
	}
	value := func(idx int) string { return strings.TrimSpace(cell(row, idx)) }
	if strict {
		if len(row) != c.count {
			return fail("Колонки", "Число колонок в строке не совпадает с заголовком. Если в комментарии есть запятая или точка с запятой, возьмите текст в кавычки.")
		}
		if c.car >= 0 && value(c.car) != strconv.FormatInt(int64(carID), 10) {
			return fail("Автомобиль", "Номер машины не совпадает. Оставьте только записи выбранного автомобиля.")
		}
		if c.distanceUnit >= 0 && (value(c.odometer) != "" || value(c.distanceUnit) != "") {
			switch strings.ToLower(value(c.distanceUnit)) {
			case "km", "км":
			default:
				return fail("Пробег", "Неизвестная единица. Укажите пробег в километрах и единицу «км».")
			}
		}
		if c.volumeUnit >= 0 && (value(c.liters) != "" || value(c.volumeUnit) != "") {
			switch strings.ToLower(value(c.volumeUnit)) {
			case "l", "л", "liters":
			default:
				return fail("Объём", "Неизвестная единица. Укажите объём в литрах и единицу «л».")
			}
		}
	}
	if c.currency >= 0 {
		code := strings.ToUpper(value(c.currency))
		switch code {
		case "РУБ", "РУБ.", "₽":
			code = "RUB"
		}
		if code != c.ledger {
			return fail("Валюта", "Валюта не соответствует колонке суммы.")
		}
	}
	if c.ledger != "RUB" && strings.Contains(value(c.amount), "₽") {
		return fail("Валюта", "Валюта не соответствует колонке суммы.")
	}
	date, err := parseCSVDate(value(c.date))
	if err != nil {
		return fail("Дата", "Неверная дата. Укажите существующую дату в формате ГГГГ-ММ, ГГГГ-ММ-ДД или ДД.ММ.ГГГГ.")
	}
	cat, ok := parseCSVCategory(value(c.category))
	if !ok {
		return fail("Категория", "Неизвестная категория. Подойдут «Топливо», «Сервис», «Мойка», «Парковка», «Страховка» или «Другое».")
	}
	if value(c.amount) == "" {
		return fail("Сумма", "Не указана сумма. Введите число больше нуля.")
	}
	amount, err := parseCSVAmount(value(c.amount), c.amountInKopecks)
	if err != nil {
		if c.amountInKopecks {
			return fail("Сумма", "Укажите положительное целое число копеек без знака валюты.")
		}
		return fail("Сумма", "Укажите положительную сумму в валюте машины, например 1250.50. Допустимо до двух знаков после запятой.")
	}
	// The web expense editor's ceiling also keeps a full file's total exact in JS.
	if strict && amount > 10_000_000_000 {
		return fail("Сумма", "Проверьте размер расхода. Допустимо до 100 000 000.")
	}
	comment := cell(row, c.comment)
	if c.commentEncoding == -1 {
		comment = strings.TrimSpace(comment)
	} else if value(c.commentEncoding) == csvCommentEscaped {
		if escaped, ok := strings.CutPrefix(comment, csvTextPrefix); ok {
			comment = decodeCSVComment.Replace(escaped)
		}
	}
	e := domain.NewExpense(date)
	if c.ledger != "RUB" {
		e.LedgerCurrency = c.ledger
	}
	if value(c.fxCode) != "" || value(c.fxMinor) != "" || value(c.fxRate) != "" {
		minor, merr := strconv.ParseInt(value(c.fxMinor), 10, 64)
		rate, rerr := strconv.ParseInt(value(c.fxRate), 10, 64)
		if merr != nil || rerr != nil {
			return fail("Валюта", "Проверьте исходную сумму и курс.")
		}
		e.Exchange = &domain.ExpenseExchange{Currency: strings.ToUpper(value(c.fxCode)), AmountMinor: minor, RateMicros: rate}
	}
	e.Category, e.Amount, e.Comment = cat, amount, comment
	if c.datePrecision >= 0 {
		if raw := strings.ToLower(value(c.datePrecision)); raw != "" {
			switch raw {
			case "day", "день", "day-only":
				e.DatePrecision = domain.DateDay
			case "month", "месяц", "month-only":
				e.DatePrecision = domain.DateMonth
			default:
				return fail("Точность даты", "Укажите day или month.")
			}
		}
	}
	if c.tankStatus >= 0 {
		if raw := strings.ToLower(value(c.tankStatus)); raw != "" {
			switch raw {
			case "full", "полный", "полный бак":
				e.TankStatus = domain.TankFull
			case "partial", "неполный", "частичная", "частичный":
				e.TankStatus = domain.TankPartial
			case "unknown", "неизвестно", "неизвестный":
				e.TankStatus = domain.TankUnknown
				e.IsFullTank = false
			default:
				return fail("Состояние бака", "Укажите full, partial или unknown.")
			}
		}
	}
	detail := func(index int) string {
		raw := cell(row, index)
		if value(c.detailsEncoding) == csvCommentEscaped {
			if text, ok := strings.CutPrefix(raw, csvTextPrefix); ok {
				return decodeCSVComment.Replace(text)
			}
		}
		return raw
	}
	if c.subcategory >= 0 {
		e.Subcategory = detail(c.subcategory)
	}
	if c.external >= 0 {
		if raw := detail(c.external); raw != "" {
			e.ExternalTransactionID = &raw
		}
	}
	if c.lineItems >= 0 {
		if raw := strings.TrimSpace(cell(row, c.lineItems)); raw != "" {
			if err := json.Unmarshal([]byte(raw), &e.LineItems); err != nil {
				return fail("Позиции", "Позиции должны быть корректным JSON-списком.")
			}
		}
	}
	if c.refundID >= 0 {
		if raw := value(c.refundID); raw != "" {
			id, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
			if err != nil || id <= 0 {
				return fail("Исходный расход", "Укажите положительный ID исходного расхода.")
			}
			e.RefundOfExpenseID = &id
		}
	}
	if c.refundReason >= 0 {
		e.RefundReason = detail(c.refundReason)
	}
	if c.links >= 0 {
		if raw := strings.TrimSpace(cell(row, c.links)); raw != "" {
			if err := json.Unmarshal([]byte(raw), &e.Links); err != nil {
				return fail("Связи", "Связи должны быть корректным JSON-списком.")
			}
		}
	}
	if s := value(c.liters); s != "" {
		if strict && cat != domain.Fuel {
			return fail("Объём", "Литры относятся только к заправке. Исправьте категорию или очистите поле.")
		}
		e.LitersML, err = parseCSVLiters(s)
		if err != nil || strict && (!decimalLiters.MatchString(s) || *e.LitersML > 9_999_999) {
			return fail("Объём", "Укажите объём в литрах от 0,001 до 9 999,999. Допустимо до трёх знаков после запятой.")
		}
	}
	if s := value(c.odometer); s != "" {
		cleaned := strings.ReplaceAll(strings.ReplaceAll(s, " ", ""), "\u00A0", "")
		cleaned = strings.TrimSuffix(strings.ToLower(cleaned), "км")
		km, err := strconv.ParseInt(strings.TrimSpace(cleaned), 10, 64)
		if err != nil || km <= 0 || km > 9999999 {
			return fail("Пробег", "Укажите целое число километров от 1 до 9 999 999.")
		}
		e.OdometerKm = &km
	}
	if rawSource := strings.ToLower(value(c.source)); rawSource != "" {
		if parsed, ok := parseCSVSource(rawSource); ok {
			e.Source = parsed
		} else if strict {
			return fail("Источник", "Оставьте поле пустым или укажите: вручную, чек, фото или голос.")
		}
	}
	if cat == domain.Fuel {
		if s := value(c.isFullTank); s != "" && e.TankStatus == "" {
			parsed, ok := parseCSVBool(s)
			if !ok {
				return fail("Полный бак", "Напишите «да» для полного бака или «нет» для неполного.")
			}
			e.IsFullTank = parsed
		}
		if s := value(c.missedPrevious); s != "" {
			parsed, ok := parseCSVBool(s)
			if !ok {
				return fail("Пропуск заправки", "Напишите «да», если пропустили прошлую заправку, иначе «нет».")
			}
			e.MissedPrevious = parsed
		}
	}
	if err := domain.PrepareExpense(&e); err != nil {
		var validation *domain.ValidationError
		if errors.As(err, &validation) {
			switch validation.Field {
			case "ledgerCurrency", "exchange":
				return fail("Валюта", validation.Message)
			case "comment":
				return fail("Описание", "Сократите комментарий до 500 символов.")
			case "lineItems":
				return fail("Позиции", validation.Message)
			case "links":
				return fail("Связи", validation.Message)
			case "refundReason", "refundOfExpenseId":
				return fail("Возврат", validation.Message)
			case "date", "datePrecision":
				return fail("Дата", validation.Message)
			case "tankStatus":
				return fail("Состояние бака", validation.Message)
			case "externalTransactionId":
				return fail("ID операции", validation.Message)
			case "source":
				return fail("Источник", "Оставьте поле пустым или укажите: вручную, чек, фото, голос или банк.")
			}
		}
		return fail("Расход", "Не удалось прочитать строку. Проверьте значения по образцу таблицы.")
	}
	return domain.CSVRecord{Row: line, Expense: e}
}

func parseCSVSource(s string) (domain.EntrySource, bool) {
	switch s {
	case "вручную":
		return domain.Manual, true
	case "чек", "qr":
		return domain.QR, true
	case "фото":
		return domain.Photo, true
	case "голос":
		return domain.Voice, true
	case "сбер", "сбербанк":
		return domain.Sber, true
	case "тбанк", "т-банк", "тинькофф":
		return domain.Tbank, true
	case "альфа", "альфа-банк":
		return domain.Alfa, true
	case "уведомление":
		return domain.Notice, true
	case "банк":
		return domain.Bank, true
	default:
		src := domain.EntrySource(s)
		return src, src.Valid()
	}
}

func parseCSVBool(s string) (bool, bool) {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "да", "yes", "полный", "полный бак":
		return true, true
	case "нет", "no", "неполный", "частичный":
		return false, true
	}
	v, err := strconv.ParseBool(strings.TrimSpace(s))
	return v, err == nil
}
