package garagemcp

import (
	"context"
	"fmt"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func requireRubleLedger(ctx context.Context, car *store.CarStore) error {
	currency, err := car.Currency(ctx)
	if err != nil {
		return err
	}
	if currency != "RUB" {
		return &domain.ValidationError{Field: "currency", Message: fmt.Sprintf("this tool uses RUB fields; open the car in the Check-in app to work with its %s ledger", currency)}
	}
	return nil
}

func readsRubleAmounts(tool string) bool {
	switch tool {
	case "get_summary", "get_expenses", "get_service_history", "get_fuel_stats",
		"get_car_passport", "prepare_service_visit", "get_period_analytics", "get_service_map",
		"get_parts_plan", "get_ownership_cost", "get_cost_per_km", "get_expense_forecast",
		"get_maintenance_forecast", "get_car_timeline", "get_ownership_report", "get_depreciation":
		return true
	default:
		return false
	}
}

func writesRubleAmount(input any) bool {
	switch in := input.(type) {
	case updateExpenseInput:
		return in.AmountKopecks != nil || in.AmountRubles != nil
	case completeMaintenanceInput:
		return in.AmountKopecks != nil
	case resolveIssueInput:
		return in.AmountKopecks != nil
	case addMaintenanceInput:
		return in.ExpectedAmountKopecks != nil
	case updateMaintenanceInput:
		return in.ExpectedAmountKopecks != nil
	case addPartInput:
		return in.AmountKopecks != nil
	case updatePartInput:
		return in.AmountKopecks != nil
	case markPartPurchasedInput:
		return in.AmountKopecks != nil
	case setOwnershipDetailsInput:
		return in.PurchasePriceKopecks != nil
	case addInsurancePolicyInput:
		return in.PremiumKopecks != nil
	case updateInsurancePolicyInput:
		return in.PremiumKopecks != nil
	default:
		return false
	}
}
