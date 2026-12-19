// Package calendar renders privacy-safe personal calendar subscriptions in
// RFC 5545 iCalendar format without external dependencies.
package calendar

import (
	"bytes"
	"cmp"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// Event is one all-day calendar entry. Dates are calendar dates, not instants.
type Event struct {
	UID          string
	Date         time.Time
	Summary      string
	Description  string
	LastModified time.Time
	RemindDays   []int
}

// Feed is a named collection of events for one subscription.
type Feed struct {
	Name   string
	Events []Event
}

const (
	lineLimit = 75
	dateOnly  = "20060102"
	stampUTC  = "20060102T150405Z"
)

// Render returns a complete RFC 5545 calendar with CRLF line endings and
// UTF-8-safe line folding.
func Render(feed Feed) []byte {
	events := append([]Event(nil), feed.Events...)
	sort.SliceStable(events, func(i, j int) bool {
		left := events[i].Date.Format(dateOnly)
		right := events[j].Date.Format(dateOnly)
		if left != right {
			return left < right
		}
		return events[i].UID < events[j].UID
	})

	var out bytes.Buffer
	line := func(value string) {
		out.WriteString(foldLine(value))
		out.WriteString("\r\n")
	}

	line("BEGIN:VCALENDAR")
	line("VERSION:2.0")
	line("PRODID:-//Checkin Garage//RU")
	line("CALSCALE:GREGORIAN")
	line("X-WR-CALNAME:" + escapeText(feed.Name))
	line("REFRESH-INTERVAL;VALUE=DURATION:PT12H")
	line("X-PUBLISHED-TTL:PT12H")

	if len(events) == 0 {
		line("BEGIN:VTIMEZONE")
		line("TZID:Etc/UTC")
		line("BEGIN:STANDARD")
		line("DTSTART:19700101T000000")
		line("TZOFFSETFROM:+0000")
		line("TZOFFSETTO:+0000")
		line("TZNAME:UTC")
		line("END:STANDARD")
		line("END:VTIMEZONE")
	}

	for _, event := range events {
		summary := escapeText(event.Summary)
		line("BEGIN:VEVENT")
		line("UID:" + escapeText(event.UID))
		modified := event.LastModified.UTC().Format(stampUTC)
		line("DTSTAMP:" + modified)
		line("LAST-MODIFIED:" + modified)
		line("DTSTART;VALUE=DATE:" + event.Date.Format(dateOnly))
		line("DTEND;VALUE=DATE:" + event.Date.AddDate(0, 0, 1).Format(dateOnly))
		line("SUMMARY:" + summary)
		if event.Description != "" {
			line("DESCRIPTION:" + escapeText(event.Description))
		}
		remindDays := slices.Clone(event.RemindDays)
		remindDays = slices.DeleteFunc(remindDays, func(day int) bool { return day <= 0 })
		slices.SortFunc(remindDays, func(a, b int) int { return cmp.Compare(b, a) })
		for _, day := range slices.Compact(remindDays) {
			line("BEGIN:VALARM")
			line("ACTION:DISPLAY")
			line("DESCRIPTION:" + summary)
			line("TRIGGER:-P" + itoa(day) + "D")
			line("END:VALARM")
		}
		line("END:VEVENT")
	}
	line("END:VCALENDAR")
	return out.Bytes()
}

// escapeText applies RFC 5545 TEXT escaping.
func escapeText(value string) string {
	value = strings.ReplaceAll(value, "\r\n", "\n")
	value = strings.ReplaceAll(value, "\r", "\n")
	var b strings.Builder
	b.Grow(len(value))
	for _, r := range value {
		switch r {
		case '\\':
			b.WriteString(`\\`)
		case ';':
			b.WriteString(`\;`)
		case ',':
			b.WriteString(`\,`)
		case '\n':
			b.WriteString(`\n`)
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// foldLine splits long lines into 75-octet chunks without breaking UTF-8
// runes. Continuation lines start with one space, which counts toward the
// 75-octet limit.
func foldLine(line string) string {
	if len(line) <= lineLimit {
		return line
	}
	var b strings.Builder
	b.Grow(len(line) + len(line)/lineLimit*3)
	first := true
	for len(line) > 0 {
		maxBytes := lineLimit
		if !first {
			maxBytes = lineLimit - 1
		}
		if len(line) <= maxBytes {
			b.WriteString(line)
			break
		}
		cut := maxBytes
		for cut > 0 && !utf8.RuneStart(line[cut]) {
			cut--
		}
		if cut == 0 {
			_, size := utf8.DecodeRuneInString(line)
			if size <= 0 {
				size = 1
			}
			cut = size
		}
		b.WriteString(line[:cut])
		line = line[cut:]
		b.WriteString("\r\n ")
		first = false
	}
	return b.String()
}

func itoa(n int) string {
	if n <= 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}
