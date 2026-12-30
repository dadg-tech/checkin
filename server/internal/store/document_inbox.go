package store

import (
	"context"

	"checkin/server/internal/domain"
)

type InboxExpense struct {
	Expense      domain.Expense `json:"expense"`
	AttachmentID int64          `json:"attachmentId"`
}

type InboxServiceLog struct {
	ServiceLog   domain.ServiceLog `json:"serviceLog"`
	AttachmentID int64             `json:"attachmentId"`
}

type DocumentInbox struct {
	Expenses    []InboxExpense    `json:"expenses"`
	ServiceLogs []InboxServiceLog `json:"serviceLogs"`
}

type inboxExpenseRow struct {
	expenseRow
	AttachmentID int64 `db:"attachment_id"`
}

func (r inboxExpenseRow) toDomain() (domain.Expense, error) {
	return r.expenseRow.toDomain()
}

// Group by attachment target so multi-page uploads produce a single review.
// A newer file changes the review key even if it replaces a deleted attachment.
func (s *CarRepo) DocumentInbox(ctx context.Context) (DocumentInbox, error) {
	var inbox DocumentInbox
	var err error
	rows, err := scanAll[inboxExpenseRow](ctx, s.DB, `SELECT `+expenseSelectCols(s.isPG())+`, docs.latest AS attachment_id
 FROM expenses e JOIN (
 SELECT expense_id, MAX(id) AS latest FROM attachments
 WHERE car_id=? AND deleted_at IS NULL AND expense_id IS NOT NULL GROUP BY expense_id
 ) docs ON docs.expense_id=e.id
 WHERE e.car_id=? AND NOT EXISTS (
 SELECT 1 FROM work_orders w WHERE w.car_id=e.car_id AND w.expense_id=e.id)
 ORDER BY docs.latest DESC`, s.scope.CarID, s.scope.CarID)
	if err != nil {
		return inbox, err
	}
	inbox.Expenses = make([]InboxExpense, 0, len(rows))
	for i := range rows {
		expense, err := rows[i].toDomain()
		if err != nil {
			return inbox, err
		}
		inbox.Expenses = append(inbox.Expenses, InboxExpense{Expense: expense, AttachmentID: rows[i].AttachmentID})
	}
	inbox.ServiceLogs, err = queryItemsInto(ctx, s.DB, func(row scanner) (InboxServiceLog, error) {
		var item InboxServiceLog
		log, err := scanServiceLogWithCount(row, &item.AttachmentID)
		item.ServiceLog = log
		return item, err
	}, []InboxServiceLog{}, `SELECT `+logSelectCols(s.isPG())+`, docs.latest
 FROM service_logs sl JOIN (
 SELECT service_log_id, MAX(id) AS latest FROM attachments
 WHERE car_id=? AND deleted_at IS NULL AND service_log_id IS NOT NULL GROUP BY service_log_id
 ) docs ON docs.service_log_id=sl.id
 WHERE sl.car_id=? ORDER BY docs.latest DESC`, s.scope.CarID, s.scope.CarID)
	return inbox, err
}
