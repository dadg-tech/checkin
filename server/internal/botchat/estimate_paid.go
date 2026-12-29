package botchat

import (
	"context"
	"fmt"
	"log/slog"
	"strings"

	"checkin/server/internal/domain"
)

func paidServiceDocument(data domain.IntakeData) bool {
	switch data.Category {
	case domain.Fuel, domain.Wash, domain.Parking, domain.Insurance:
		return false
	}
	if data.IsItemizedReceipt() && len(data.Works) == 0 && len(data.Parts) == 0 {
		return false
	}
	return data.IsWorkOrder || len(data.Works) > 0 || len(data.Parts) > 0
}

func paidDocumentLines(data domain.IntakeData) []domain.PaidLine {
	var lines []domain.PaidLine
	add := func(name string, amount *domain.Kopecks) {
		if amount == nil || *amount <= 0 || strings.TrimSpace(name) == "" {
			return
		}
		lines = append(lines, domain.PaidLine{Name: name, Amount: *amount})
	}
	for _, work := range data.Works {
		add(work.Title, work.Amount)
	}
	for _, part := range data.Parts {
		add(part.Name, part.Amount)
	}
	return lines
}

func (s *chatSession) paidEstimateNote(ctx context.Context, data domain.IntakeData) string {
	if !paidServiceDocument(data) {
		return ""
	}
	estimate, ok, err := s.service.RecentAgreedEstimate(ctx)
	if err != nil {
		slog.Warn("compare paid work order with estimate", "error", err)
		return ""
	}
	if !ok {
		return ""
	}
	return renderEstimatePaid(domain.CompareEstimatePaid(estimate.Text, paidDocumentLines(data), data.Amount))
}

func renderEstimatePaid(cmp domain.EstimatePaidComparison) string {
	if !cmp.OK {
		return ""
	}
	lines := []string{
		"Смета · " + domain.FormatRublesRU(cmp.EstimateTotal),
		"Оплачено · " + domain.FormatRublesRU(cmp.PaidTotal),
	}
	switch {
	case cmp.Delta > 0:
		lines = append(lines, "Переплата · "+domain.FormatRublesRU(cmp.Delta)+paidPercent(cmp))
	case cmp.Delta < 0:
		lines = append(lines, "Экономия · "+domain.FormatRublesRU(-cmp.Delta)+paidPercent(cmp))
	default:
		lines = append(lines, "Сумма совпала со сметой")
	}
	if len(cmp.Increases) > 0 {
		lines = append(lines, "Дороже:")
		lines = append(lines, cappedPaidLines(len(cmp.Increases), func(i int) string {
			item := cmp.Increases[i]
			return escapeHTML(truncateRunes(item.Name, 60)) + " · " + domain.FormatRublesRU(item.Estimate) + " → " + domain.FormatRublesRU(item.Paid)
		})...)
	}
	if len(cmp.Added) > 0 {
		lines = append(lines, "Новые позиции:")
		lines = append(lines, cappedPaidLines(len(cmp.Added), func(i int) string {
			item := cmp.Added[i]
			return escapeHTML(truncateRunes(item.Name, 60)) + " · " + domain.FormatRublesRU(item.Amount)
		})...)
	}
	return "📊 <b>Смета и оплаченный наряд</b>\n" + quoteBlock(lines...)
}

func paidPercent(cmp domain.EstimatePaidComparison) string {
	if !cmp.HasPercent || cmp.Delta == 0 {
		return ""
	}
	percent := cmp.Percent
	if percent < 0 {
		percent = -percent
	}
	return fmt.Sprintf(" · %d%%", percent)
}

func cappedPaidLines(n int, line func(int) string) []string {
	limit := n
	if limit > 5 {
		limit = 5
	}
	out := make([]string, 0, limit+1)
	for i := 0; i < limit; i++ {
		out = append(out, line(i))
	}
	if n > limit {
		out = append(out, fmt.Sprintf("Ещё · %d", n-limit))
	}
	return out
}
