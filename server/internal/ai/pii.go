package ai

import "regexp"

var identifier = regexp.MustCompile(`(?i)[a-z0-9]{17}|(?:\b(?:\d{4}[\s-]?){3}\d{4}\b)|(?:\b\d{4}\s*[•*….-]{1,6}\s*\d{4}\b)|[авекмнорстухabekmhopctyx][\s-]*[0-9]{3}[\s-]*[авекмнорстухabekmhopctyx]{2}[\s-]*[0-9]{2,3}|(?:^|[^0-9])(?:(?:\+?7|8)[ ().-]*|\+)?\(?[0-9]{3}[ ).-]*[0-9]{3}[ .-]*[0-9]{2}[ .-]*[0-9]{2}(?:[^0-9]|$)|[^\s@]+@[^\s@]+|[a-z][a-z0-9+.-]*://\S*|\bwww\.\S*`)

// Labeled personal details and full links may contain identifiers beyond the
// formats recognized by ContainsPII.
var (
	documentIdentityLine = regexp.MustCompile(`(?im)(?:^|[\t;|])[ \t]*(?:фио|ф\.и\.о\.|фамилия|клиент|заказчик|покупатель|владелец|собственник|контактное лицо|представитель|адрес(?: клиента| регистрации)?|телефон|тел\.|паспорт|кассир|карта|номер карты|комментарий|гос[. ]*номер|регистрационный (?:знак|номер)(?:[ \t]+(?:тс|автомобиля))?|номер[ \t]+(?:тс|автомобиля)|vin|вин)(?:[ \t]*[:=№][ \t]*(?:\r?\n[^\r\n]*)?|[\t ]+)[^\r\n\t;|]*`)
	estimateURL          = regexp.MustCompile(`(?i)(?:[a-z][a-z0-9+.-]*://|\bwww\.)[^\s<>"|]+`)
)

func ContainsPII(text string) bool {
	return identifier.MatchString(text)
}

// ContainsDocumentPII checks both identifiers and common labeled document fields.
func ContainsDocumentPII(text string) bool {
	return ContainsPII(text) || documentIdentityLine.MatchString(text)
}

// RedactPII removes recognized identifiers, links, and labeled personal fields.
func RedactPII(text string) string {
	text = documentIdentityLine.ReplaceAllString(text, " [скрыто]")
	text = estimateURL.ReplaceAllString(text, "[скрыто]")
	for ContainsPII(text) {
		text = identifier.ReplaceAllString(text, " [скрыто] ")
	}
	return text
}
