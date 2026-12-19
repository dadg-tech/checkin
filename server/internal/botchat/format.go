package botchat

import (
	"html"
	"strings"
)

func escapeHTML(s string) string {
	return html.EscapeString(s)
}

func plainVisibleText(htmlStr string) string {
	var b strings.Builder
	b.Grow(len(htmlStr))
	inTag := false
	for i := 0; i < len(htmlStr); i++ {
		switch htmlStr[i] {
		case '<':
			inTag = true
		case '>':
			inTag = false
		default:
			if !inTag {
				b.WriteByte(htmlStr[i])
			}
		}
	}
	return html.UnescapeString(b.String())
}

func quoteBlock(lines ...string) string {
	kept := make([]string, 0, len(lines))
	for _, line := range lines {
		if strings.TrimSpace(line) == "" {
			continue
		}
		kept = append(kept, line)
	}
	if len(kept) == 0 {
		return ""
	}
	return "<blockquote>" + strings.Join(kept, "\n") + "</blockquote>"
}
