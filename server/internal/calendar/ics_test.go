package calendar

import (
	"bytes"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func assertCRLF(t *testing.T, data []byte) {
	t.Helper()
	if len(data) < 2 || data[len(data)-2] != '\r' || data[len(data)-1] != '\n' {
		t.Fatalf("render must end with CRLF: %q", data)
	}
	for i, b := range data {
		if b == '\n' && (i == 0 || data[i-1] != '\r') {
			t.Fatalf("bare LF at byte %d: %q", i, data)
		}
		if b == '\r' && (i+1 >= len(data) || data[i+1] != '\n') {
			t.Fatalf("bare CR at byte %d: %q", i, data)
		}
	}
}

func physicalLines(data []byte) []string {
	text := strings.TrimSuffix(string(data), "\r\n")
	if text == "" {
		return nil
	}
	return strings.Split(text, "\r\n")
}

func unfoldLines(lines []string) []string {
	var logical []string
	for _, line := range lines {
		if strings.HasPrefix(line, " ") && len(logical) > 0 {
			logical[len(logical)-1] += line[1:]
			continue
		}
		logical = append(logical, line)
	}
	return logical
}

func TestRenderCalendarRFC5545AndDeterministicOrder(t *testing.T) {
	t.Parallel()
	msk := time.FixedZone("MSK", 3*3600)
	feed := Feed{
		Name: "Чек-ин — гараж",
		Events: []Event{
			{
				UID:          "rem-2@checkin",
				Date:         time.Date(2026, 4, 15, 0, 0, 0, 0, time.UTC),
				Summary:      "Напоминание: Позвонить, уточнить; масло \\ фильтр",
				Description:  "Первая строка\nВторая строка",
				LastModified: time.Date(2026, 3, 1, 10, 20, 30, 0, msk),
				RemindDays:   []int{1, 7, 0, 7, -2},
			},
			{
				UID:          "maint-1@checkin",
				Date:         time.Date(2026, 4, 15, 0, 0, 0, 0, time.UTC),
				Summary:      "ТО: Замена масла · BMW X5",
				LastModified: time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC),
			},
			{
				UID:          "war-1-a@checkin",
				Date:         time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC),
				Summary:      "Гарантия: АКБ · BMW X5",
				LastModified: time.Date(2026, 2, 2, 0, 0, 0, 0, time.UTC),
				RemindDays:   []int{14},
			},
		},
	}

	first := Render(feed)
	assertCRLF(t, first)
	feed.Events[0], feed.Events[2] = feed.Events[2], feed.Events[0]
	feed.Events[2].RemindDays = []int{7, 1}
	if second := Render(feed); !bytes.Equal(first, second) {
		t.Fatalf("render is not deterministic:\n%s\n---\n%s", first, second)
	}
	if again := Render(feed); !bytes.Equal(first, again) {
		t.Fatal("repeated render differs")
	}
	if !utf8.Valid(first) {
		t.Fatal("render produced invalid UTF-8")
	}

	logical := unfoldLines(physicalLines(first))
	wantPrefix := []string{
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//Checkin Garage//RU",
		"CALSCALE:GREGORIAN",
		"X-WR-CALNAME:Чек-ин — гараж",
		"REFRESH-INTERVAL;VALUE=DURATION:PT12H",
		"X-PUBLISHED-TTL:PT12H",
	}
	for i, want := range wantPrefix {
		if logical[i] != want {
			t.Fatalf("line %d = %q, want %q", i, logical[i], want)
		}
	}
	if bytes.Contains(first, []byte("METHOD:PUBLISH")) {
		t.Fatal("subscription feed should not include METHOD:PUBLISH")
	}
	empty := Render(Feed{Name: "Чек-ин — гараж"})
	if !bytes.Contains(empty, []byte("BEGIN:VTIMEZONE\r\n")) || bytes.Contains(empty, []byte("BEGIN:VEVENT")) {
		t.Fatalf("empty feed should contain VTIMEZONE and no VEVENT:\n%s", empty)
	}
	if last := logical[len(logical)-1]; last != "END:VCALENDAR" {
		t.Fatalf("last line = %q", last)
	}

	// Sort by date, then UID: war-1-a (Jan 2), maint-1 (Apr 15), rem-2 (Apr 15).
	uidA := slicesIndex(logical, "UID:war-1-a@checkin")
	uidB := slicesIndex(logical, "UID:maint-1@checkin")
	uidC := slicesIndex(logical, "UID:rem-2@checkin")
	if uidA < 0 || uidB < 0 || uidC < 0 || !(uidA < uidB && uidB < uidC) {
		t.Fatalf("unexpected UID order: %d %d %d\n%s", uidA, uidB, uidC, first)
	}

	wantLines := map[string]int{
		"DTSTAMP:20260301T072030Z":       1,
		"LAST-MODIFIED:20260301T072030Z": 1,
		"DTSTART;VALUE=DATE:20260415":    2,
		"DTEND;VALUE=DATE:20260416":      2,
		"SUMMARY:Напоминание: Позвонить\\, уточнить\\; масло \\\\ фильтр": 1,
		"DESCRIPTION:Первая строка\\nВторая строка":                       1,
		"BEGIN:VALARM":                3,
		"END:VALARM":                  3,
		"ACTION:DISPLAY":              3,
		"TRIGGER:-P7D":                1,
		"TRIGGER:-P1D":                1,
		"TRIGGER:-P14D":               1,
		"DTSTART;VALUE=DATE:20260102": 1,
		"DTEND;VALUE=DATE:20260103":   1,
	}
	for want, count := range wantLines {
		if got := slicesCount(logical, want); got != count {
			t.Errorf("line %q count = %d, want %d\n%s", want, got, count, first)
		}
	}
	// The event without a reminder has no VALARM.
	if slicesIndex(logical, "TRIGGER:-P7D") >= slicesIndex(logical, "TRIGGER:-P1D") {
		t.Fatal("VALARMs should be ordered by descending lead time")
	}
	start := uidB
	end := start + slicesIndex(logical[start:], "END:VEVENT")
	for i := start; i < end; i++ {
		if logical[i] == "BEGIN:VALARM" {
			t.Fatal("event with empty RemindDays rendered a VALARM")
		}
	}
	// The reminder without LastModified? All have timestamps; count UTC stamps.
	if got := slicesCount(logical, "DTSTAMP:20260201T000000Z"); got != 1 {
		t.Fatalf("maintenance DTSTAMP count = %d", got)
	}
}

func TestRenderFoldsUTF8SafeAt75Octets(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("Ж", 60) + ", " + strings.Repeat("масло; ", 20) + "конец"
	feed := Feed{
		Name: "Очень длинное название календаря " + strings.Repeat("гаража ", 10),
		Events: []Event{{
			UID:          "long@checkin",
			Date:         time.Date(2026, 5, 1, 0, 0, 0, 0, time.UTC),
			Summary:      long,
			LastModified: time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC),
		}},
	}
	data := Render(feed)
	assertCRLF(t, data)
	lines := physicalLines(data)
	folded := false
	for _, line := range lines {
		if len(line) > 75 {
			t.Fatalf("line is %d octets, want <=75: %q", len(line), line)
		}
		if !utf8.ValidString(line) {
			t.Fatalf("line split a UTF-8 rune: %q", line)
		}
		if strings.HasPrefix(line, " ") {
			folded = true
		}
	}
	if !folded {
		t.Fatal("long line was not folded")
	}
	logical := unfoldLines(lines)
	want := "SUMMARY:" + escapeText(long)
	if slicesCount(logical, want) != 1 {
		t.Fatalf("unfolded summary mismatch\nwant: %s\ngot: %s", want, strings.Join(logical, "\n"))
	}
	if slicesCount(logical, "X-WR-CALNAME:"+escapeText(feed.Name)) != 1 {
		t.Fatal("folded calendar name did not unfold")
	}
}

func TestRenderEscapingAndEmptyCalendar(t *testing.T) {
	t.Parallel()
	raw := "A\\B; C, D\nE\r\nF\rG"
	event := Event{
		UID:          "esc@checkin",
		Date:         time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC),
		Summary:      raw,
		Description:  raw,
		LastModified: time.Date(2026, 5, 1, 0, 0, 0, 0, time.UTC),
	}
	logical := unfoldLines(physicalLines(Render(Feed{Name: "A,B; C\\D\nE", Events: []Event{event}})))
	want := `A\\B\; C\, D\nE\nF\nG`
	if slicesCount(logical, "SUMMARY:"+want) != 1 {
		t.Fatalf("summary escaping wrong: %v", logical)
	}
	if slicesCount(logical, "DESCRIPTION:"+want) != 1 {
		t.Fatalf("description escaping wrong: %v", logical)
	}
	if slicesCount(logical, `X-WR-CALNAME:A\,B\; C\\D\nE`) != 1 {
		t.Fatalf("calendar name escaping wrong: %v", logical)
	}

	empty := Render(Feed{Name: "Пусто"})
	assertCRLF(t, empty)
	if strings.Contains(string(empty), "BEGIN:VEVENT") {
		t.Fatal("empty feed rendered an event")
	}
	if !bytes.HasSuffix(empty, []byte("END:VCALENDAR\r\n")) {
		t.Fatal("empty feed does not end with VCALENDAR")
	}
}

func slicesIndex(list []string, value string) int {
	for i, item := range list {
		if item == value {
			return i
		}
	}
	return -1
}

func slicesCount(list []string, value string) int {
	count := 0
	for _, item := range list {
		if item == value {
			count++
		}
	}
	return count
}
