package store

import (
	"context"
	"database/sql"
	"encoding/json"

	"checkin/server/internal/domain"
)

type ServiceMap struct {
	Assignments           []ZoneAssignment
	Logs                  []ServiceMapLog
	Expenses              []domain.Expense
	UnavailablePaymentIDs []int64
}

type ZoneAssignment struct {
	Target string               `json:"target"`
	ID     int64                `json:"id"`
	Zones  []domain.ServiceZone `json:"zones"`
}

type ServiceMapLog struct {
	domain.ServiceLog
	SharedAttachmentID *int64             `json:"sharedAttachmentId,omitempty"`
	Receipt            *ServiceMapReceipt `json:"receipt,omitempty"`
}

type ServiceMapReceipt struct {
	ExpenseID int64          `json:"expenseId"`
	Amount    domain.Kopecks `json:"amountKopecks"`
	Shared    bool           `json:"shared"`
}

func mapPaymentsSQL(pg bool) string {
	return `
	SELECT sl.id AS log_id, sl.expense_id, FALSE AS shared, sl.kind
	FROM service_logs sl
	WHERE sl.car_id = ?1 AND sl.expense_id IS NOT NULL
	UNION ALL
	SELECT p.service_log_id, p.expense_id, COALESCE(` + sqlJSONArrayLen(pg, "o.log_ids") + ` > 1, FALSE), 'service'
	FROM service_log_payments p
	LEFT JOIN work_orders o ON o.car_id = p.car_id AND o.expense_id = p.expense_id
	WHERE p.car_id = ?1 AND NOT EXISTS (
		SELECT 1 FROM telegram_intake_batches b
		WHERE b.car_id = p.car_id AND b.expense_id = p.expense_id AND b.confirmed_visit = 1
		  AND p.service_log_id IN (` + sqlJSONInInts(pg, "b.service_log_ids") + `)
	)
	UNION ALL
	SELECT sl.id, b.expense_id, ` + sqlJSONArrayLen(pg, "b.service_log_ids") + ` > 1, sl.kind
	FROM telegram_intake_batches b
	JOIN ` + sqlJSONEachInts(pg, "b.service_log_ids", "j") + ` ON TRUE
	JOIN service_logs sl ON sl.car_id = b.car_id AND sl.id = j.value
	WHERE b.car_id = ?1 AND b.expense_id IS NOT NULL
	    AND sl.expense_id IS NULL AND ` + sqlJSONArrayLen(pg, "b.additional_expense_ids") + ` = 0`
}

// History needs one primary receipt per log, while payment eligibility and
// spending calculations must include every receipt of a split visit.
func allServicePaymentsSQL(pg bool) string {
	return mapPaymentsSQL(pg) + `
	UNION ALL
	SELECT service_log_id, expense_id, FALSE, 'service'
	FROM pilot_additional_payments WHERE car_id = ?1`
}

func standaloneServiceSQL(pg bool) string {
	return `category = 'service'
	AND id NOT IN (SELECT expense_id FROM (` + allServicePaymentsSQL(pg) + `) AS all_p WHERE kind <> 'document')`
}

// Keep purchases, documents and orders whose last log was deleted visible on
// the map. They are already accounted for and cannot fund another visit.
func unavailablePaymentSQL(pg bool) string {
	return `id IN (
	SELECT expense_id FROM (` + mapPaymentsSQL(pg) + `) AS map_p WHERE kind = 'document'
	UNION ALL SELECT expense_id FROM work_orders WHERE car_id = ?1
	UNION ALL SELECT purchase_expense_id FROM tire_sets WHERE car_id = ?1 AND purchase_expense_id IS NOT NULL
	UNION ALL SELECT expense_id FROM supplies WHERE car_id = ?1 AND expense_id IS NOT NULL
)`
}

type reservedExpenseRow struct {
	expenseRow
	Reserved bool `db:"reserved"`
}

func (r reservedExpenseRow) toDomain() (domain.Expense, error) {
	return r.expenseRow.toDomain()
}

func availableServicePaymentSQL(pg bool) string {
	return standaloneServiceSQL(pg) + " AND NOT " + unavailablePaymentSQL(pg)
}

type zoneTarget struct{ name, table, eligible string }

func zoneTargetsFor(pg bool) []zoneTarget {
	return []zoneTarget{
		{"log", "service_logs", "kind <> 'document'"},
		{"expense", "expenses", standaloneServiceSQL(pg)},
		{"maintenance", "maintenance_items", "kind = 'service'"},
		{"issue", "car_issues", "status = 'open'"},
		{"symptom", "symptoms", "1=1"},
	}
}

func (s *MaintenanceRepo) SetServiceZones(ctx context.Context, target string, id int64, zones []domain.ServiceZone) error {
	return setServiceZones(ctx, s.DB, s.isPG(), s.scope.CarID, target, id, zones)
}

func setServiceZones(ctx context.Context, db interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}, pg bool, carID domain.CarID, target string, id int64, zones []domain.ServiceZone) error {
	if zones == nil {
		return &domain.ValidationError{Field: "zones", Message: "Укажите узлы или передайте пустой список."}
	}
	if err := domain.ValidateServiceZones(zones); err != nil {
		return err
	}
	for _, t := range zoneTargetsFor(pg) {
		if t.name == target {
			raw, err := json.Marshal(zones)
			if err != nil {
				return err
			}
			result, err := db.ExecContext(ctx, "UPDATE "+t.table+" SET service_zones = ?3 WHERE car_id = ?1 AND id = ?2 AND "+t.eligible, carID, id, string(raw))
			return checkDeleted(result, err)
		}
	}
	return &domain.ValidationError{Field: "target", Message: "Выберите допустимый вид записи."}
}

func inheritServiceZones(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, log domain.ServiceLog) error {
	if log.Kind == domain.LogDocument || log.MaintenanceItemID == nil && log.IssueID == nil && log.ExpenseID == nil {
		return nil
	}
	// Linking hides the standalone payment on the map. Preserve its zones
	// unless the job has more specific assignments from a task or an issue.
	aggSQL := `SELECT json_group_array(value)`
	if pg {
		aggSQL = `SELECT json_agg(value ORDER BY value)::text`
	}
	_, err := tx.ExecContext(ctx, `
		UPDATE service_logs SET service_zones = COALESCE(
			(`+aggSQL+` FROM (
				SELECT z.value FROM maintenance_items m JOIN `+sqlJSONEachTexts(pg, "m.service_zones", "z")+` ON TRUE
				WHERE m.car_id = ?1 AND m.id = ?2 AND m.kind = 'service'
				UNION
				SELECT z.value FROM car_issues i JOIN `+sqlJSONEachTexts(pg, "i.service_zones", "z")+` ON TRUE
				WHERE i.car_id = ?1 AND i.id = ?3
			) AS zones_union HAVING COUNT(*) > 0),
			(SELECT service_zones FROM expenses WHERE car_id = ?1 AND id = ?5),
			'[]'
		) WHERE car_id = ?1 AND id = ?4`, carID, log.MaintenanceItemID, log.IssueID, log.ID, log.ExpenseID)
	return err
}

func (s *MaintenanceRepo) ServiceMap(ctx context.Context) (ServiceMap, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return ServiceMap{}, err
	}
	defer tx.Rollback()
	pg := s.isPG()
	carID := s.scope.CarID
	result := ServiceMap{Assignments: []ZoneAssignment{}, Expenses: []domain.Expense{}}
	result.Logs, err = serviceMapLogs(ctx, tx, pg, carID)
	if err != nil {
		return ServiceMap{}, err
	}
	rows, err := scanAll[reservedExpenseRow](ctx, tx, `SELECT `+expenseSelectCols(pg)+`, `+unavailablePaymentSQL(pg)+` AS reserved
		FROM expenses e WHERE e.car_id = ?1 AND `+standaloneServiceSQL(pg)+`
		ORDER BY e.entry_date DESC, e.id DESC`, carID)
	if err != nil {
		return ServiceMap{}, err
	}
	for i := range rows {
		expense, err := rows[i].toDomain()
		if err != nil {
			return ServiceMap{}, err
		}
		result.Expenses = append(result.Expenses, expense)
		if rows[i].Reserved {
			result.UnavailablePaymentIDs = append(result.UnavailablePaymentIDs, expense.ID)
		}
	}
	for _, t := range zoneTargetsFor(pg) {
		rows, err := tx.QueryContext(ctx, "SELECT id, service_zones FROM "+t.table+" WHERE car_id = ?1 AND service_zones <> '[]' AND "+t.eligible+" ORDER BY id", carID)
		if err != nil {
			return ServiceMap{}, err
		}
		for rows.Next() {
			entry := ZoneAssignment{Target: t.name}
			var raw []byte
			if err = rows.Scan(&entry.ID, &raw); err != nil {
				rows.Close()
				return ServiceMap{}, err
			}
			if err = json.Unmarshal(raw, &entry.Zones); err != nil {
				rows.Close()
				return ServiceMap{}, err
			}
			result.Assignments = append(result.Assignments, entry)
		}
		if err = rows.Err(); err != nil {
			return ServiceMap{}, err
		}
	}
	return result, tx.Commit()
}

func (s *MaintenanceRepo) SubsystemSummary(ctx context.Context, items []domain.MaintenanceItem) (domain.VehicleSubsystemSummary, error) {
	tx, err := s.summaryDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.VehicleSubsystemSummary{}, err
	}
	defer tx.Rollback()

	maintenanceStatus := make(map[int64]domain.MaintenanceStatus, len(items))
	for _, item := range items {
		if item.Kind == domain.MaintenanceService {
			maintenanceStatus[item.ID] = item.Status
		}
	}

	byZone := make(map[domain.ServiceZone]*domain.SubsystemSummaryItem, len(domain.AllServiceZones))
	summary := domain.VehicleSubsystemSummary{
		Items: make([]domain.SubsystemSummaryItem, len(domain.AllServiceZones)),
	}
	for i, z := range domain.AllServiceZones {
		summary.Items[i] = domain.SubsystemSummaryItem{Zone: z, Status: domain.SubsystemNoData}
		byZone[z] = &summary.Items[i]
	}

	carID := s.scope.CarID
	for _, t := range zoneTargetsFor(s.isPG()) {
		rows, err := tx.QueryContext(ctx, "SELECT id, service_zones FROM "+t.table+" WHERE car_id = ?1 AND "+t.eligible, carID)
		if err != nil {
			return domain.VehicleSubsystemSummary{}, err
		}
		for rows.Next() {
			var id int64
			var raw []byte
			if err = rows.Scan(&id, &raw); err != nil {
				rows.Close()
				return domain.VehicleSubsystemSummary{}, err
			}
			var zones []domain.ServiceZone
			if len(raw) > 0 && string(raw) != "[]" {
				if err = json.Unmarshal(raw, &zones); err != nil {
					rows.Close()
					return domain.VehicleSubsystemSummary{}, err
				}
			}
			if len(zones) == 0 {
				summary.UnassignedCount++
				continue
			}
			for _, z := range zones {
				entry, ok := byZone[z]
				if !ok {
					continue
				}
				entry.RecordCount++
				if t.name == "issue" {
					entry.UrgentCount++
				} else if t.name == "maintenance" {
					switch maintenanceStatus[id] {
					case domain.MaintenanceOverdue:
						entry.UrgentCount++
					case domain.MaintenanceDueSoon:
						entry.SoonCount++
					}
				}
			}
		}
		if err = rows.Err(); err != nil {
			rows.Close()
			return domain.VehicleSubsystemSummary{}, err
		}
		rows.Close()
	}

	for i := range summary.Items {
		item := &summary.Items[i]
		switch {
		case item.RecordCount == 0:
			item.Status = domain.SubsystemNoData
		case item.UrgentCount > 0:
			item.Status = domain.SubsystemUrgent
		case item.SoonCount > 0:
			item.Status = domain.SubsystemSoon
		default:
			item.Status = domain.SubsystemOK
		}
	}
	return summary, tx.Commit()
}

func serviceMapLogs(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID) ([]ServiceMapLog, error) {

	rows, err := tx.QueryContext(ctx, `
		WITH payments AS (`+mapPaymentsSQL(pg)+`),
		additional AS (
			SELECT p.service_log_id, SUM(e.amount_kopecks) AS amount
			FROM pilot_additional_payments p
			JOIN expenses e ON e.car_id = p.car_id AND e.id = p.expense_id
			WHERE p.car_id = ?1 GROUP BY p.service_log_id
		),
		shared_files AS (
			SELECT j.value AS log_id, a.id AS attachment_id
			FROM telegram_intake_batches b
			JOIN attachments a ON a.car_id = b.car_id AND a.id = b.attachment_id
			    AND a.service_log_id = `+sqlJSONExtractFirstInt(pg, "b.service_log_ids")+` AND a.deleted_at IS NULL
			JOIN `+sqlJSONEachOrderedInts(pg, "b.service_log_ids", "j")+` ON j.key > 0
			WHERE b.car_id = ?1 AND b.expense_id IS NULL
		)
		SELECT `+logSelectCols(pg)+`, e.id, e.amount_kopecks + COALESCE(a.amount, 0), COALESCE(p.shared, FALSE), f.attachment_id
		FROM service_logs sl
		LEFT JOIN shared_files f ON f.log_id = sl.id
		LEFT JOIN payments p ON p.log_id = sl.id
		LEFT JOIN additional a ON a.service_log_id = sl.id
		LEFT JOIN expenses e ON e.id = p.expense_id AND e.car_id = sl.car_id
		WHERE sl.car_id = ?1 AND sl.kind <> 'document'
		ORDER BY sl.done_date DESC, sl.id DESC`, carID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	logs := []ServiceMapLog{}
	remaining := make(map[int64]domain.Kopecks)
	for rows.Next() {
		var expenseID, attachmentID *int64
		var amount *domain.Kopecks
		var shared bool
		log, err := scanServiceLogWithCount(rows, &expenseID, &amount, &shared, &attachmentID)
		if err != nil {
			return nil, err
		}
		entry := ServiceMapLog{ServiceLog: log, SharedAttachmentID: attachmentID}
		if expenseID != nil {
			if log.ExpenseID == nil || shared {
				entry.Receipt = &ServiceMapReceipt{*expenseID, *amount, shared}
			}
			if !shared {
				entry.Amount = amount
			} else if log.Amount != nil {
				left, ok := remaining[*expenseID]
				if !ok {
					left = *amount
				}
				if left >= 0 {
					remaining[*expenseID] = left - *log.Amount
				}
			}
		}
		logs = append(logs, entry)
	}
	for i, log := range logs {
		if log.Receipt != nil && remaining[log.Receipt.ExpenseID] < 0 {
			logs[i].Amount = nil
		}
	}
	return logs, rows.Err()
}
