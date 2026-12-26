package reminders

import (
	"context"
	"html"
	"time"
	"unicode/utf16"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (s *Service) digestInsight(ctx context.Context, scope domain.CarScope, kind, periodKey string, buildInput func() ai.DigestInsightInput) string {
	if !s.ai.HasAssistant() {
		return ""
	}
	s.store.RenewDADGPay(ctx, scope.UserID)
	user, err := s.store.User(ctx, scope.UserID)
	if err != nil || !user.Notifications.AIInsights || !user.AllowsAnalyticsInsights() {
		return ""
	}
	summary, err := s.store.GetAIDigestInsight(ctx, scope.CarID, kind, periodKey)
	if err != nil {
		return ""
	}
	if summary == "" {
		// Leave headroom for Telegram delivery so a slow AI call never starves the pass deadline.
		if deadline, ok := ctx.Deadline(); ok && time.Until(deadline) < 10*time.Second {
			return ""
		}
		aiCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
		defer cancel()
		input := buildInput()
		input.Kind = kind
		if car, err := s.forCar(scope).Car(aiCtx); err == nil {
			stats := car.FuelStats
			if stats.ConsumptionAnomalyPercent != nil {
				input.FuelAnomaly = &ai.DigestFuelAnomaly{
					LatestLitersPer100Km: stats.AvgLitersPer100Km, BaselineLitersPer100Km: stats.Baseline90dLitersPer100Km,
					IncreasePercent: *stats.ConsumptionAnomalyPercent,
				}
			}
		}
		summary, _, err = s.ai.SummarizeDigest(aiCtx, ai.Scope{UserID: scope.UserID, CarID: scope.CarID}, input)
		if err != nil || s.store.SaveAIDigestInsight(aiCtx, scope.CarID, kind, periodKey, summary) != nil {
			return ""
		}
	}
	return "\n\n<b>Вывод ИИ</b>\n" + html.EscapeString(summary)
}

func appendDigestInsight(report, insight string) string {
	if insight == "" {
		return report
	}
	// Count the escaped HTML too so adding the insight cannot exceed Telegram's limit.
	if len(utf16.Encode([]rune(report+insight))) > 4096 {
		return report
	}
	return report + insight
}

func monthlyInsightInput(report *store.MonthlyReport) ai.DigestInsightInput {
	input := ai.DigestInsightInput{
		Current: report.Current, Previous: &report.Previous, DistanceKm: report.DistanceKm,
		CategoryChanges: report.CategoryChanges,
	}
	for _, item := range report.Forecast.Entries[:min(len(report.Forecast.Entries), 3)] {
		input.Upcoming = append(input.Upcoming, ai.DigestMaintenance{
			Title: "Плановое ТО", Date: item.Date, Status: string(item.Reason),
		})
	}
	return input
}

func weeklyInsightInput(digest *store.WeeklyDigest) ai.DigestInsightInput {
	input := ai.DigestInsightInput{
		Current: domain.PeriodTotals{
			TotalKopecks: digest.WeekSpendKopecks, EntryCount: digest.WeekEntryCount,
			From: digest.WeekStart.Format("2006-01-02"), To: digest.WeekEnd.Format("2006-01-02"),
		},
		DistanceKm: digest.DistanceKm,
	}
	if digest.WeeklyNormKopecks != nil {
		input.WeeklyNormKopecks = digest.WeeklyNormKopecks.String()
	}
	for _, event := range digest.UpcomingMaintenance[:min(len(digest.UpcomingMaintenance), 3)] {
		input.Upcoming = append(input.Upcoming, ai.DigestMaintenance{
			Title: "Плановое ТО", Date: event.Date, Status: string(event.Status),
		})
	}
	return input
}
