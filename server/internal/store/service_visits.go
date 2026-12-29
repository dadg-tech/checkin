package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"

	"checkin/server/internal/domain"
)

type VisitPayment struct {
	Currency        string `json:"currency"`
	Comment         string `json:"comment"`
	ExpectedMatches *int   `json:"expectedMatches,omitempty"`
}

type VisitPlan struct {
	Symptoms    string          `json:"symptoms"`
	Questions   string          `json:"questions"`
	Revisions   []VisitRevision `json:"revisions"`
	FollowUpIDs []int64         `json:"followUpIds,omitempty"`
}

type VisitRevision struct {
	Text      string          `json:"text"`
	Decisions []VisitDecision `json:"decisions"`
}

type VisitDecision struct {
	Line   int    `json:"line"`
	Title  string `json:"title"`
	Status string `json:"status"`
}

func (s *MaintenanceRepo) createVisitPayment(ctx context.Context, tx *sql.Tx, input *WorkOrderInput) error {
	payment := input.NewPayment
	if input.ExpenseID != 0 {
		return &domain.ValidationError{Field: "newPayment", Message: "Выберите новый или существующий платёж."}
	}
	if !domain.SupportedCurrency(payment.Currency) {
		return &domain.ValidationError{Field: "currency", Message: "Выберите валюту журнала."}
	}
	expense := domain.Expense{
		Category: "service", Amount: input.PaidKopecks, Date: input.PaidDate,
		LedgerCurrency: payment.Currency, Comment: payment.Comment, Source: domain.Manual, OdometerKm: input.OdometerKm,
	}
	expected := 0
	if payment.ExpectedMatches != nil {
		expected = *payment.ExpectedMatches
	}
	if err := checkMatchingServicePayments(ctx, tx, s.scope.CarID, expense, expected); err != nil {
		return err
	}
	expense, err := s.insertExpense(ctx, tx, expense, "")
	input.ExpenseID = expense.ID
	return err
}

func (s *MaintenanceRepo) recordVisitPlan(ctx context.Context, tx *sql.Tx, input WorkOrderInput) (string, error) {
	if input.Visit == nil {
		return "", nil
	}
	plan := *input.Visit
	plan.FollowUpIDs = nil
	for _, text := range []string{plan.Symptoms, plan.Questions} {
		if strings.ContainsRune(text, 0) {
			return "", &domain.ValidationError{Field: "visit", Message: "Проверьте текст визита."}
		}
		if err := domain.ValidateLength("visit", text, 4000); err != nil {
			return "", err
		}
	}
	if len(plan.Revisions) > 5 {
		return "", &domain.ValidationError{Field: "visit", Message: "Сохраните до пяти версий сметы."}
	}
	seenDeferred := make(map[string]bool)
	for i, revision := range plan.Revisions {
		if err := domain.ValidateLength("visit", revision.Text, 20000); err != nil {
			return "", err
		}
		if strings.ContainsRune(revision.Text, 0) || strings.TrimSpace(revision.Text) == "" || len(revision.Decisions) > 100 {
			return "", &domain.ValidationError{Field: "visit", Message: "Проверьте версию сметы."}
		}
		seenLines := make(map[int]bool)
		for _, decision := range revision.Decisions {
			title := strings.TrimSpace(decision.Title)
			if decision.Line < 1 || seenLines[decision.Line] || title == "" ||
				strings.ContainsRune(title, 0) || (decision.Status != "approved" && decision.Status != "deferred") {
				return "", &domain.ValidationError{Field: "visit", Message: "Проверьте решения по позициям сметы."}
			}
			if err := domain.ValidateLength("visit", title, 120); err != nil {
				return "", err
			}
			seenLines[decision.Line] = true
			key := strings.ToLower(title)
			if i != len(plan.Revisions)-1 || decision.Status != "deferred" || seenDeferred[key] {
				continue
			}
			seenDeferred[key] = true
			issue := domain.CarIssue{
				Title: title, Severity: domain.SeverityLow, ReportedDate: input.PaidDate, ReportedOdometerKm: input.OdometerKm,
			}
			if err := domain.ValidateIssue(issue); err != nil {
				return "", err
			}
			if err := insertIssue(ctx, tx, s.scope.CarID, &issue, "", ""); err != nil {
				return "", err
			}
			plan.FollowUpIDs = append(plan.FollowUpIDs, issue.ID)
		}
	}
	raw, err := json.Marshal(plan)
	return string(raw), err
}
