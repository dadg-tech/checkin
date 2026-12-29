package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"checkin/server/internal/app/maintenance"
	"checkin/server/internal/domain"
)

var ErrWorkOrderConflict = errors.New("payment changed or order already committed")

type WorkOrderInput struct {
	ExpenseID   int64              `json:"expenseId"`
	PaidKopecks domain.Kopecks     `json:"paidKopecks"`
	PaidDate    string             `json:"paidDate"`
	EstimateID  *int64             `json:"estimateId,omitempty"`
	Text        string             `json:"text,omitempty"`
	OdometerKm  *int64             `json:"odometerKm,omitempty"`
	Works       []WorkOrderLine    `json:"works"`
	Warranty    *WorkOrderWarranty `json:"warranty,omitempty"`
	NewPayment  *VisitPayment      `json:"newPayment,omitempty"`
	Visit       *VisitPlan         `json:"visit,omitempty"`
}

type WorkOrderLine struct {
	PriceBreakdown    *PriceBreakdown      `json:"priceBreakdown,omitempty"`
	ServiceLogID      *int64               `json:"serviceLogId,omitempty"`
	Title             string               `json:"title"`
	Amount            *domain.Kopecks      `json:"amountKopecks,omitempty"`
	MaintenanceItemID *int64               `json:"maintenanceItemId,omitempty"`
	IssueID           *int64               `json:"issueId,omitempty"`
	Zones             []domain.ServiceZone `json:"zones,omitempty"`
	Parts             []PartInput          `json:"parts,omitempty"`
	Supplies          []domain.SupplyUse   `json:"supplies,omitempty"`
}

type WorkOrderWarranty struct {
	Title      string `json:"title"`
	Months     int64  `json:"months"`
	DistanceKm *int64 `json:"distanceKm,omitempty"`
}

type WorkOrderResult struct {
	PriceBreakdowns map[int64]PriceBreakdown `json:"priceBreakdowns,omitempty"`
	ExpenseID       int64                    `json:"expenseId"`
	LogIDs          []int64                  `json:"logIds"`
}

func (s *MaintenanceRepo) CommitWorkOrder(ctx context.Context, input WorkOrderInput, key, today string) (WorkOrderResult, bool, error) {
	var result WorkOrderResult
	if strings.TrimSpace(key) == "" {
		return result, false, &domain.ValidationError{Field: "Idempotency-Key", Message: "Укажите ключ запроса."}
	}
	if err := domain.ValidateIdempotencyKey(key); err != nil {
		return result, false, err
	}
	raw, err := json.Marshal(input)
	if err != nil {
		return result, false, err
	}
	hash := sha256.Sum256(raw)
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return result, false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return result, false, err
	}
	if input.NewPayment == nil {
		if err := s.requireAuthor(ctx, tx, "expenses", input.ExpenseID); err != nil {
			return result, false, err
		}
	}
	carID := s.scope.CarID
	// A replay must match the same participant and request, even after the
	// issue is resolved and the stock has already been consumed.
	var logIDs []byte
	var matches bool
	err = tx.QueryRowContext(ctx, `
		SELECT expense_id, log_ids, request_hash = ? AND created_by_user_id IS NOT DISTINCT FROM ?
		FROM work_orders WHERE car_id = ? AND request_key = ?`, hash[:], actorArg(ctx), carID, key).
		Scan(&result.ExpenseID, &logIDs, &matches)
	if err == nil {
		if !matches {
			return WorkOrderResult{}, false, ErrIdempotencyConflict
		}
		if err := json.Unmarshal(logIDs, &result.LogIDs); err != nil {
			return WorkOrderResult{}, false, err
		}
		err = s.readOrderPrices(ctx, tx, &result)
		return result, false, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return result, false, err
	}
	if input.NewPayment != nil {
		if err := s.createVisitPayment(ctx, tx, &input); err != nil {
			return result, false, err
		}
	}
	if err := s.checkOrder(ctx, tx, &input); err != nil {
		return result, false, err
	}
	var recorded map[int64]domain.ServiceLog
	if input.Works[0].ServiceLogID != nil {
		recorded, err = s.intakeOrderLogs(ctx, tx, input)
		if err != nil {
			return result, false, err
		}
	}
	if err := s.checkOrderPrices(ctx, tx, input, recorded); err != nil {
		return result, false, err
	}
	result.ExpenseID = input.ExpenseID
	for _, line := range input.Works {
		// A lone job can use the full payment. Never apportion an unknown
		// total across several jobs when forecasting their next cost.
		if len(input.Works) == 1 && line.Amount == nil && line.ServiceLogID == nil {
			line.Amount = &input.PaidKopecks
		}
		id, err := s.recordOrderLine(ctx, tx, input, line, recorded)
		if err != nil {
			return WorkOrderResult{}, false, err
		}
		result.LogIDs = append(result.LogIDs, id)
		if line.PriceBreakdown != nil {
			if err := s.saveOrderPrice(ctx, tx, id, *line.PriceBreakdown); err != nil {
				return WorkOrderResult{}, false, err
			}
			if result.PriceBreakdowns == nil {
				result.PriceBreakdowns = make(map[int64]PriceBreakdown)
			}
			result.PriceBreakdowns[id] = *line.PriceBreakdown
		}
	}
	if preset := input.Warranty; preset != nil {
		w := domain.WarrantyInput{
			ExpenseID: &input.ExpenseID, Title: preset.Title, Months: preset.Months,
			StartDate: input.PaidDate, DistanceKm: preset.DistanceKm,
		}
		if w.DistanceKm != nil {
			w.StartKm = input.OdometerKm
		}
		if err := saveWarrantyTx(ctx, tx, s.scope.CarID, newRecordUUID(), w, today); err != nil {
			return WorkOrderResult{}, false, err
		}
	}
	logIDs, err = json.Marshal(result.LogIDs)
	if err != nil {
		return WorkOrderResult{}, false, err
	}
	visit, err := s.recordVisitPlan(ctx, tx, input)
	if err != nil {
		return WorkOrderResult{}, false, err
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO work_orders (car_id, expense_id, estimate_id, text, created_by_user_id, created_at, request_key, request_hash, log_ids, visit_plan)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		carID, input.ExpenseID, input.EstimateID, input.Text, actorArg(ctx), domain.Timestamp(), key, hash[:], string(logIDs), visit)
	if err != nil {
		return WorkOrderResult{}, false, err
	}
	if err := protectTelegramVisit(ctx, tx, s.isPG(), s.scope.CarID, input.ExpenseID); err != nil {
		return WorkOrderResult{}, false, err
	}
	err = tx.Commit()
	return result, err == nil, err
}

func (s *MaintenanceRepo) checkOrder(ctx context.Context, tx *sql.Tx, input *WorkOrderInput) error {
	if strings.ContainsRune(input.Text, 0) {
		return &domain.ValidationError{Field: "text", Message: "Проверьте текст заказ-наряда."}
	}
	if err := domain.ValidateLength("text", input.Text, 20000); err != nil {
		return err
	}
	if len(input.Works) < 1 || len(input.Works) > 100 {
		return &domain.ValidationError{Field: "works", Message: "Укажите от 1 до 100 работ."}
	}
	if input.PaidKopecks <= 0 {
		return &domain.ValidationError{Field: "paidKopecks", Message: "Укажите сумму платежа."}
	}
	if err := domain.ValidateDate("paidDate", input.PaidDate); err != nil {
		return err
	}
	editor := s.scope.Role == string(domain.RoleEditor)
	if editor && input.Warranty != nil {
		return ErrCarForbidden
	}
	if input.EstimateID != nil {
		id := *input.EstimateID
		if err := s.requireAuthor(ctx, tx, "agreed_estimates", id); err != nil {
			return err
		}
		var itemID, issueID *int64
		err := tx.QueryRowContext(ctx, `
			SELECT maintenance_item_id, issue_id FROM agreed_estimates WHERE car_id = ? AND id = ?`, s.scope.CarID, id).
			Scan(&itemID, &issueID)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if err := s.validateEstimateLinks(ctx, tx, itemID, issueID, false); err != nil {
			return err
		}
	}
	var used bool
	if err := tx.QueryRowContext(ctx, `
		SELECT EXISTS (SELECT 1 FROM work_orders WHERE car_id = ? AND (expense_id = ? OR estimate_id = ?))`,
		s.scope.CarID, input.ExpenseID, input.EstimateID).Scan(&used); err != nil {
		return err
	}
	if used {
		return ErrWorkOrderConflict
	}
	var expense domain.Expense
	var err error
	supplement := input.Works[0].ServiceLogID != nil
	if supplement {
		expense, err = scanExpenseWithCount(tx.QueryRowContext(ctx, `SELECT `+expenseSelectCols(s.isPG())+`
			FROM expenses e WHERE e.car_id = ?1 AND e.id = ?2 AND e.category = 'service'
			AND NOT EXISTS (SELECT 1 FROM service_logs WHERE car_id = ?1 AND expense_id = ?2)
			AND NOT EXISTS (SELECT 1 FROM service_payment_links WHERE car_id = ?1 AND expense_id = ?2)
			AND NOT EXISTS (SELECT 1 FROM tire_sets WHERE car_id = ?1 AND purchase_expense_id = ?2)
			AND NOT EXISTS (SELECT 1 FROM supplies WHERE car_id = ?1 AND expense_id = ?2)`, s.scope.CarID, input.ExpenseID))
	} else {
		expense, err = s.workExpense(ctx, tx, input.ExpenseID)
	}
	if err != nil {
		return err
	}
	if input.PaidKopecks != expense.Amount || input.PaidDate != expense.Date {
		return ErrWorkOrderConflict
	}
	if supplement && input.OdometerKm != nil && (expense.OdometerKm == nil || *input.OdometerKm != *expense.OdometerKm) {
		return ErrWorkOrderConflict
	}
	if input.OdometerKm == nil {
		input.OdometerKm = expense.OdometerKm
	}
	remaining := expense.Amount
	scheduled := make(map[int64]bool)
	for _, line := range input.Works {
		if (line.ServiceLogID != nil) != supplement || supplement && (line.Amount != nil || line.MaintenanceItemID != nil || len(line.Zones) > 0) {
			return &domain.ValidationError{Field: "works", Message: "В наряде из Telegram можно только дополнить записанные работы."}
		}
		if len(line.Parts) != 0 {
			if err := s.requireOwner(ctx); err != nil {
				return err
			}
		}
		if len(line.Parts) > 100 || len(line.Supplies) > 100 {
			return &domain.ValidationError{Field: "works", Message: "Укажите до 100 деталей и 100 списаний для каждой работы."}
		}
		if line.Amount != nil {
			if *line.Amount <= 0 || *line.Amount > remaining {
				return &domain.ValidationError{Field: "amountKopecks", Message: "Проверьте цены работ. Их сумма не должна превышать платёж."}
			}
			remaining -= *line.Amount
		}
		if id := line.MaintenanceItemID; id != nil {
			if scheduled[*id] {
				return &domain.ValidationError{Field: "maintenanceItemId", Message: "Укажите каждое дело только один раз."}
			}
			scheduled[*id] = true
		}
	}
	return nil
}

func (s *MaintenanceRepo) recordOrderLine(ctx context.Context, tx *sql.Tx, input WorkOrderInput, line WorkOrderLine, recorded map[int64]domain.ServiceLog) (int64, error) {
	work := domain.WorkInput{DoneDate: input.PaidDate, OdometerKm: input.OdometerKm, Amount: line.Amount, Supplies: line.Supplies}
	kind := domain.LogService
	if line.IssueID != nil {
		kind = domain.LogRepair
	}
	title := strings.TrimSpace(line.Title)
	job := domain.CreateServiceLogInput{
		WorkInput: work, Title: title, Kind: kind, MaintenanceItemID: line.MaintenanceItemID, Zones: line.Zones,
	}
	if err := domain.ValidateCreateServiceLog(job); err != nil {
		return 0, err
	}
	var log domain.ServiceLog
	if line.ServiceLogID != nil {
		log = recorded[*line.ServiceLogID]
		line.MaintenanceItemID = log.MaintenanceItemID
	}
	issue, err := s.orderIssue(ctx, tx, line)
	if err != nil {
		return 0, err
	}
	var id int64
	if line.ServiceLogID != nil {
		id = log.ID
		err = s.supplementIntakeLog(ctx, tx, input.ExpenseID, log, line)
	} else {
		id, err = s.createOrderLog(ctx, tx, input.ExpenseID, job, line.IssueID)
	}
	if err != nil {
		return 0, err
	}
	if line.IssueID != nil {
		if err := markIssueResolved(ctx, tx, s.scope.CarID, &issue, id); err != nil {
			return 0, err
		}
	}
	zones := slices.Clone(line.Zones)
	for _, part := range line.Parts {
		if part.ServiceLogID != 0 {
			return 0, &domain.ValidationError{Field: "serviceLogId", Message: "Деталь устанавливается в текущей работе."}
		}
		part.ServiceLogID = id
		if err := s.savePartTx(ctx, tx, newRecordUUID(), part); err != nil {
			return 0, err
		}
		if !slices.Contains(zones, part.Zone) {
			zones = append(zones, part.Zone)
		}
	}
	if len(zones) != 0 && line.ServiceLogID == nil {
		if err := setServiceZones(ctx, tx, s.isPG(), s.scope.CarID, "log", id, zones); err != nil {
			return 0, err
		}
	}
	return id, nil
}

func (s *MaintenanceRepo) createOrderLog(ctx context.Context, tx *sql.Tx, expenseID int64, job domain.CreateServiceLogInput, issueID *int64) (int64, error) {
	carID := s.scope.CarID
	var item domain.MaintenanceItem
	var err error
	if id := job.MaintenanceItemID; id != nil {
		item, err = maintenanceByID(ctx, tx, carID, *id)
		if err != nil {
			return 0, err
		}
		if err := s.requireAuthor(ctx, tx, "maintenance_items", *id); err != nil {
			return 0, err
		}
		if item.Kind != domain.MaintenanceService {
			return 0, &domain.ValidationError{Field: "maintenanceItemId", Message: "Выберите дело по обслуживанию автомобиля."}
		}
		if item.LastDoneDate != nil && *item.LastDoneDate > job.DoneDate {
			return 0, &domain.ValidationError{Field: "maintenanceItemId", Message: "Это дело уже выполнено позже даты визита."}
		}
	}
	// Amount is the line price for maintenance forecasts. Only the existing
	// expense represents money spent; no new payment may be created here.
	log := maintenance.NewServiceLog(job.Kind, job.Title, job.WorkInput)
	log.ExpenseID, log.IssueID, log.MaintenanceItemID = &expenseID, issueID, job.MaintenanceItemID
	result, err := maintenance.AppendLog(ctx, workTx{s, tx, "", "work-orders"}, log, job.Supplies, domain.Service, nil)
	if err != nil {
		return 0, err
	}
	id := result.Log.ID
	if job.MaintenanceItemID != nil {
		if err := maintenance.Reschedule(&item, domain.CompleteMaintenanceInput{WorkInput: job.WorkInput}, result.Car.OdometerKm); err != nil {
			return 0, err
		}
		if err := s.writeMaintenance(ctx, tx, &item); err != nil {
			return 0, err
		}
		if err := recordCarRetentionWrite(ctx, tx, s.scope.CarID, RetentionMaintenanceComplete, id, retentionRecordTarget(item.ID), result.Log.CreatedAt); err != nil {
			return 0, err
		}
	}
	return id, nil
}

func (s *MaintenanceRepo) orderIssue(ctx context.Context, tx *sql.Tx, line WorkOrderLine) (domain.CarIssue, error) {
	var issue domain.CarIssue
	if line.IssueID == nil {
		return issue, nil
	}
	if err := s.requireAuthor(ctx, tx, "car_issues", *line.IssueID); err != nil {
		return issue, err
	}
	issue, err := issueByID(ctx, tx, s.scope.CarID, *line.IssueID)
	if err != nil {
		return issue, err
	}
	if issue.Status != domain.IssueOpen {
		return issue, ErrAlreadyResolved
	}
	if existing := issue.MaintenanceItemID; existing != nil {
		if err := s.requireAuthor(ctx, tx, "maintenance_items", *existing); err != nil {
			return issue, err
		}
		if line.MaintenanceItemID != nil && *existing != *line.MaintenanceItemID {
			return issue, &domain.ValidationError{Field: "maintenanceItemId", Message: "С проблемой уже связано другое дело."}
		}
	} else {
		issue.MaintenanceItemID = line.MaintenanceItemID
	}
	return issue, nil
}
