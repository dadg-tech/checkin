package intake

import (
	"context"
	"regexp"
	"strconv"
	"strings"
)

func (e *Engine) CanReadImages() bool {
	return e != nil && e.ocr != nil
}

// DashboardText uses sparse OCR for an explicitly identified instrument panel.
// Uncaptioned photos share the first local OCR pass with receipts.
func (e *Engine) DashboardText(ctx context.Context, data []byte) (string, error) {
	if !e.CanReadImages() {
		return "", ErrNoText
	}
	if reader, ok := e.ocr.(interface {
		RecognizeDashboardText(context.Context, []byte) (string, error)
	}); ok {
		return reader.RecognizeDashboardText(ctx, data)
	}
	return e.ocr.RecognizeText(ctx, data)
}

var (
	panelDocument = regexp.MustCompile(`(?i)чек|итог|сумма|руб|₽|ндс|азс|бензин|заказ|ремонт|работы|запчасти|автосервис|стоимость|оплат|цена|фискал|\d\s*л(?:итр\p{L}*)?(?:$|\s)`)
	panelCue      = regexp.MustCompile(`(?i)(?:^|[^\p{L}])(?:[oо0][dд][oо0](?:meter)?|одометр|пробег|trip|range|запас хода|[кk][мm])(?:$|[^\p{L}])`)
	panelLabel    = regexp.MustCompile(`(?i)^(?:[oо0][dд][oо0](?:meter)?|одометр|(?:общий )?пробег)\s*[:=]?\s*`)
	panelValue    = regexp.MustCompile(`(?i)^(\d{1,7}|\d{1,3}(?: \d{3}){1,2})\s*([кk][мm])?$`)
	otherGauge    = regexp.MustCompile(`(?i)^(?:trip|range|запас хода|суточный|до заправки|до сервиса|до то)`)
	gaugeNumber   = regexp.MustCompile(`\d`)
)

// ParseDashboard returns (0, true) for an ambiguous panel. Never feed a trip
// distance, speed or range to the much more permissive expense parser.
func ParseDashboard(text string, explicit bool) (km int64, dashboard bool) {
	if panelDocument.MatchString(text) {
		return 0, explicit
	}
	if !explicit && !panelCue.MatchString(text) {
		// A tight crop can leave only a large integer. Do not record it as
		// either a payment or mileage until the sender supplies a caption.
		digits := strings.TrimSpace(text)
		return 0, panelValue.MatchString(digits) && len(removeNumericSpaces(digits)) >= 5
	}
	var labeled, plain int64
	var pendingLabel, ambiguous bool
	for raw := range strings.SplitSeq(text, "\n") {
		line := strings.Join(strings.Fields(raw), " ")
		if line == "" {
			continue
		}
		label := panelLabel.FindString(line)
		line = strings.TrimPrefix(line, label)
		hasLabel := pendingLabel || label != ""
		pendingLabel = line == ""
		if otherGauge.MatchString(line) {
			// A label alone could refer to the next line.
			if !gaugeNumber.MatchString(line) {
				ambiguous = true
			}
			continue
		}
		match := panelValue.FindStringSubmatch(line)
		if match == nil {
			continue
		}
		digits := removeNumericSpaces(match[1])
		if !hasLabel && (len(digits) < 4 || match[2] == "" && !explicit) {
			continue
		}
		value, err := strconv.ParseInt(digits, 10, 64)
		if err != nil || value < 1 || value > 9_999_999 {
			return 0, true
		}
		if hasLabel {
			if labeled != 0 && labeled != value {
				return 0, true
			}
			labeled = value
		} else {
			if plain != 0 && plain != value {
				ambiguous = true
			}
			plain = value
		}
	}
	if labeled > 0 {
		return labeled, true
	}
	if ambiguous {
		return 0, true
	}
	return plain, true
}
