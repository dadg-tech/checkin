package intake

import (
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"checkin/server/internal/domain"
	"checkin/server/internal/receipts"
)

const maxBatchItems = 8

const unrecognizedBatchMessage = "Не удалось распознать расходы. Скажите, например: «заправка 3400 52 литра и мойка 900»."

type BatchExpenseDraft = domain.BatchExpenseDraft

type BatchParseResult struct {
	Transcript string
	Items      []BatchExpenseDraft
	Warnings   []string
}

// ParseBatchText turns one spoken or typed Russian or English phrase into editable
// expense drafts. It never writes to the journal.
func ParseBatchText(raw string, now time.Time) BatchParseResult {
	transcript := strings.TrimSpace(raw)
	result := BatchParseResult{
		Transcript: transcript,
		Items:      []BatchExpenseDraft{},
		Warnings:   []string{},
	}
	if transcript == "" {
		result.Warnings = append(result.Warnings, unrecognizedBatchMessage)
		return result
	}

	normalized := strings.TrimSpace(domain.NormalizeRussianNumbers(transcript))
	normalized = strings.ReplaceAll(normalized, "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")

	today := now.Format(time.DateOnly)
	sharedDate := ""
	skipped := false
	for _, segment := range segmentBatchText(normalized, now) {
		if len(result.Items) >= maxBatchItems {
			result.Warnings = append(result.Warnings, "За один раз можно разобрать не более 8 расходов.")
			break
		}
		segment = cleanBatchSegment(segment)
		if segment == "" {
			continue
		}
		segment, ambiguousGallons := normalizeVoiceUnits(segment)
		data, hasDate := parseBatchSegment(segment, now)
		date := today
		if hasDate {
			sharedDate = data.Date
			date = data.Date
		} else if sharedDate != "" {
			date = sharedDate
		}
		date = normalizeBatchDate(date, today)
		if !batchSegmentHasExpense(data) {
			skipped = true
			continue
		}

		lower := strings.ToLower(strings.ReplaceAll(segment, "ё", "е"))
		fullTank := detectWatchTank(lower) == domain.WatchTankFull
		category := data.Category
		if fullTank && !category.Valid() {
			category = domain.Fuel
		}
		if !category.Valid() {
			category = domain.Other
		}
		var warnings []string
		if ambiguousGallons {
			warnings = append(warnings, "Укажите объём вручную или уточните вид галлона: США или британский.")
		}
		if data.Amount == 0 {
			warnings = append(warnings, "Сумма не распознана — укажите вручную")
		}
		result.Items = append(result.Items, BatchExpenseDraft{
			Category:      category,
			AmountKopecks: data.Amount,
			LitersML:      data.LitersML,
			OdometerKm:    data.OdometerKm,
			FullTank:      fullTank,
			Date:          date,
			Comment:       data.Comment,
			Warnings:      warnings,
		})
	}
	if len(result.Items) == 0 {
		result.Warnings = append(result.Warnings, unrecognizedBatchMessage)
	} else if skipped {
		result.Warnings = append(result.Warnings, "Часть фразы не распознана и пропущена.")
	}
	return result
}

var (
	voiceMiles   = regexp.MustCompile(`(?i)\b(\d{1,3}(?:,\d{3}){1,2}|\d{1,7}(?:[.,]\d{1,2})?)\s*(?:mi|miles?)\b`)
	voiceGallons = regexp.MustCompile(`(?i)\b(\d{1,5}(?:[.,]\d{1,3})?)\s*(us|uk|imperial)?\s*(?:gallons?|gal)\b`)
)

// Keep the original transcript. Convert only explicit units in the parsing copy,
// so a volume or mileage cannot be mistaken for an expense amount.
func normalizeVoiceUnits(text string) (string, bool) {
	text = voiceMiles.ReplaceAllStringFunc(text, func(value string) string {
		raw := voiceMiles.FindStringSubmatch(value)[1]
		if len(raw) >= 5 && raw[len(raw)-4] == ',' {
			raw = strings.ReplaceAll(raw, ",", "")
		}
		miles, _ := strconv.ParseFloat(strings.ReplaceAll(raw, ",", "."), 64)
		return strconv.FormatInt(int64(math.Round(miles*1.609344)), 10) + " km"
	})
	ambiguous := false
	text = voiceGallons.ReplaceAllStringFunc(text, func(value string) string {
		fields := voiceGallons.FindStringSubmatch(value)
		if fields[2] == "" {
			ambiguous = true
			return " "
		}
		gallons, _ := strconv.ParseFloat(strings.ReplaceAll(fields[1], ",", "."), 64)
		factor := 4.54609
		if strings.EqualFold(fields[2], "US") {
			factor = 3.785411784
		}
		return strconv.FormatFloat(gallons*factor, 'f', 3, 64) + " liters"
	})
	return text, ambiguous
}

func parseBatchSegment(segment string, now time.Time) (domain.IntakeData, bool) {
	data := ParseLocal(segment, domain.Voice, now)
	hasDate := relativeDate(segment, now) != "" ||
		dateISO_RE.MatchString(segment) ||
		dateRU_RE.MatchString(segment) ||
		receipts.ExtractText(segment, now).Date != nil
	return data, hasDate
}

func normalizeBatchDate(date, today string) string {
	if date == "" || domain.ValidateDate("date", date) != nil || date > today {
		return today
	}
	return date
}

func batchSegmentHasExpense(data domain.IntakeData) bool {
	return data.Amount > 0 || data.LitersML != nil || data.OdometerKm != nil || data.Category.Valid()
}

func cleanBatchSegment(segment string) string {
	segment = strings.ReplaceAll(segment, ";", " ")
	segment = strings.ReplaceAll(segment, "\n", " ")
	segment = strings.Join(strings.Fields(segment), " ")
	return strings.Trim(segment, " ,;")
}

type batchDelimiter struct {
	start    int
	end      int
	explicit bool
}

func segmentBatchText(text string, now time.Time) []string {
	delimiters := findBatchDelimiters(text)
	if len(delimiters) == 0 {
		if trimmed := strings.TrimSpace(text); trimmed != "" {
			return []string{trimmed}
		}
		return nil
	}

	var segments []string
	segmentStart := 0
	for i, delimiter := range delimiters {
		rightEnd := len(text)
		if i+1 < len(delimiters) {
			rightEnd = delimiters[i+1].start
		}
		left := strings.TrimSpace(text[segmentStart:delimiter.start])
		right := strings.TrimSpace(text[delimiter.end:rightEnd])
		if left != "" && right != "" && batchShouldSplit(left, right, now, delimiter.explicit) {
			segments = append(segments, left)
			segmentStart = delimiter.end
		}
	}
	if tail := strings.TrimSpace(text[segmentStart:]); tail != "" {
		segments = append(segments, tail)
	}
	return segments
}

func batchShouldSplit(left, right string, now time.Time, explicit bool) bool {
	if explicit {
		return batchHasAnchor(left, now) && batchHasAnchor(right, now)
	}
	leftData := ParseLocal(left, domain.Voice, now)
	if leftData.Amount <= 0 {
		return false
	}
	return batchHasAnchor(right, now)
}

func batchHasAnchor(segment string, now time.Time) bool {
	data := ParseLocal(segment, domain.Voice, now)
	if data.Amount > 0 {
		return true
	}
	lower := strings.ToLower(strings.ReplaceAll(segment, "ё", "е"))
	return detectCategory(lower, false) != "" || detectWatchTank(lower) != ""
}

func findBatchDelimiters(text string) []batchDelimiter {
	var delimiters []batchDelimiter
	for i := 0; i < len(text); {
		switch text[i] {
		case '\n', ';':
			delimiters = append(delimiters, batchDelimiter{start: i, end: i + 1, explicit: true})
			i++
			continue
		case ',':
			if !batchDecimalComma(text, i) {
				delimiters = append(delimiters, batchDelimiter{start: i, end: i + 1})
			}
			i++
			continue
		}
		r, size := utf8.DecodeRuneInString(text[i:])
		if unicode.IsLetter(r) {
			start := i
			word, end, _ := batchWordAt(text, i)
			i = end
			switch word {
			case "и", "еще", "плюс", "потом", "также", "and", "plus", "then", "also":
				delimiters = append(delimiters, batchDelimiter{start: start, end: end})
			case "а":
				look := end
				for look < len(text) {
					nextRune, nextSize := utf8.DecodeRuneInString(text[look:])
					if !unicode.IsSpace(nextRune) {
						break
					}
					look += nextSize
				}
				if look > end {
					if next, nextEnd, ok := batchWordAt(text, look); ok && next == "также" {
						delimiters = append(delimiters, batchDelimiter{start: start, end: nextEnd})
						i = nextEnd
					}
				}
			}
			continue
		}
		i += size
	}
	return delimiters
}

func batchWordAt(text string, start int) (string, int, bool) {
	if start >= len(text) {
		return "", start, false
	}
	r, size := utf8.DecodeRuneInString(text[start:])
	if !unicode.IsLetter(r) && !unicode.IsDigit(r) {
		return "", start, false
	}
	end := start + size
	for end < len(text) {
		next, nextSize := utf8.DecodeRuneInString(text[end:])
		if !unicode.IsLetter(next) && !unicode.IsDigit(next) {
			break
		}
		end += nextSize
	}
	word := strings.ToLower(strings.ReplaceAll(text[start:end], "ё", "е"))
	return word, end, true
}

func batchDecimalComma(text string, index int) bool {
	if index <= 0 || index+1 >= len(text) {
		return false
	}
	prev, _ := utf8.DecodeLastRuneInString(text[:index])
	next, _ := utf8.DecodeRuneInString(text[index+1:])
	return unicode.IsDigit(prev) && unicode.IsDigit(next)
}
