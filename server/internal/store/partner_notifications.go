package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"checkin/server/internal/pilot"
)

// Reusing an old ID for a new Telegram recipient would expose earlier requests.
func (s *IntegrationRepo) BindPartners(ctx context.Context, partners []pilot.Partner, botID int64) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// A different bot has its own chat history. Never carry consent across bots.
	if _, err = tx.ExecContext(ctx, `UPDATE pilot_recipients SET accepting=0,last_command=0,bot_id=? WHERE bot_id<>?`, botID, botID); err != nil {
		return err
	}
	ids := make([]string, 0, len(partners))
	for _, p := range partners {
		ids = append(ids, p.ID)
		var id string
		err = tx.QueryRowContext(ctx, `INSERT INTO pilot_recipients(partner_id,telegram_id,kind,bot_id) VALUES(?,?,?,?)
   ON CONFLICT(partner_id) DO UPDATE SET kind=excluded.kind
   WHERE pilot_recipients.kind=excluded.kind AND pilot_recipients.telegram_id=excluded.telegram_id RETURNING partner_id`, p.ID, p.TelegramID, p.Kind, botID).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			return errors.New("pilot partner ID is already bound to a different Telegram account or role")
		}
		if err != nil {
			return err
		}
	}
	// Keep historical bindings, but re-enabling a removed partner requires /ready.
	raw, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE pilot_recipients SET accepting=0 WHERE partner_id NOT IN (`+sqlJSONInTexts(s.IsPostgres(), "?")+`)`, string(raw)); err != nil {
		return err
	}
	return tx.Commit()
}

type PilotNotice struct {
	ID, RequestID, ChatID int64
	Partner, Event, State string
}

func (s *IntegrationRepo) PilotNotices(ctx context.Context) ([]PilotNotice, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT n.id,r.id,coalesce(u.telegram_id,0),coalesce(n.partner_id,''),n.event,r.state
 FROM pilot_notifications n JOIN pilot_requests r ON r.id=n.request_id
 JOIN cars c ON c.id=r.car_id JOIN users u ON u.id=c.user_id
 WHERE n.due<=? AND c.archived_at IS NULL ORDER BY n.id LIMIT 32`, time.Now().Unix())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var notices []PilotNotice
	for rows.Next() {
		var n PilotNotice
		if err = rows.Scan(&n.ID, &n.RequestID, &n.ChatID, &n.Partner, &n.Event, &n.State); err != nil {
			return nil, err
		}
		notices = append(notices, n)
	}
	return notices, rows.Err()
}

func (s *IntegrationRepo) FinishPilotNotice(ctx context.Context, id int64, retry bool) error {
	if retry {
		_, err := s.DB.ExecContext(ctx,
			"UPDATE pilot_notifications SET retries=retries+1,due=?+CASE WHEN retries>=8 THEN 3600 ELSE 15 << CAST(retries AS INTEGER) END WHERE id=?",
			time.Now().Unix(), id)
		return err
	}
	_, err := s.DB.ExecContext(ctx, "DELETE FROM pilot_notifications WHERE id=?", id)
	return err
}
