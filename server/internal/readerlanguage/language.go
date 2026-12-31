package readerlanguage

import (
	"strings"
	"time"

	"checkin/server/internal/domain"
	"golang.org/x/text/language"
)

type Language string

const (
	Russian Language = "ru"
	English Language = "en"
)

func Resolve(preference, acceptLanguage string) Language {
	switch Language(preference) {
	case Russian:
		return Russian
	case English:
		return English
	}
	tags, _, err := language.ParseAcceptLanguage(acceptLanguage)
	if err == nil {
		for _, tag := range tags {
			base, confidence := tag.Base()
			if confidence != language.Exact {
				continue
			}
			switch Language(base.String()) {
			case Russian:
				return Russian
			case English:
				return English
			}
		}
	}
	return Russian
}

func (l Language) Text(ru, en string) string {
	if l == English {
		return en
	}
	return ru
}

func (l Language) Date(value string) string {
	date := value
	if instant, err := time.Parse(time.RFC3339, value); err == nil {
		date = instant.Format(time.DateOnly)
	}
	if l != English {
		return domain.FormatDateRU(date)
	}
	if day, err := time.Parse(time.DateOnly, date); err == nil {
		return day.Format("2 January 2006")
	}
	return value
}

func (l Language) ShortDate(value string) string {
	if day, err := time.Parse(time.DateOnly, value); err == nil {
		return day.Format(l.Text("02.01.2006", "2 Jan 2006"))
	}
	return value
}

func (l Language) Odometer(km int64) string {
	label := domain.FormatOdometerRU(km)
	if l == English {
		return strings.NewReplacer("\u202f", ",", "км", "km").Replace(label)
	}
	return label
}

func (l Language) Rubles(amount domain.Kopecks) string {
	label := domain.FormatRublesRU(amount)
	if l == English {
		number := strings.TrimSuffix(label, " ₽")
		return strings.NewReplacer(" ", ",", ",", ".").Replace(number) + " ₽"
	}
	return label
}
