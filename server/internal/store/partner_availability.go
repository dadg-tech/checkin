package store

import (
	"context"
	"database/sql"
	"slices"

	"checkin/server/internal/pilot"
)

// Private chat message IDs are ordered even if handlers run concurrently.
// A replayed /ready must not undo a later /pause.
func (s *IntegrationRepo) SetPartnerAvailability(ctx context.Context, p pilot.Partner, messageID int, accepting bool) (bool, error) {
	if messageID <= 0 {
		return false, pilot.ErrConflict
	}
	var current bool
	err := s.DB.QueryRowContext(ctx, `UPDATE pilot_recipients SET
 accepting=CASE WHEN last_command<?1 THEN ?2 ELSE accepting END,
 last_command=CASE WHEN last_command > ?1 THEN last_command ELSE ?1 END
 WHERE partner_id=?3 AND kind=?4 AND telegram_id=?5 RETURNING accepting`,
		messageID, flagInt(accepting), p.ID, p.Kind, p.TelegramID).Scan(&current)
	return current, err
}

func (s *IntegrationRepo) PilotRecipientStatus(ctx context.Context, partnerID, kind string, telegramID, botID int64) (accepting bool, retrying int, err error) {
	err = s.DB.QueryRowContext(ctx, `SELECT accepting,
  (SELECT count(*) FROM pilot_notifications WHERE partner_id=? AND retries>0)
  FROM pilot_recipients WHERE partner_id=? AND kind=? AND telegram_id=? AND bot_id=?`,
		partnerID, partnerID, kind, telegramID, botID).Scan(&accepting, &retrying)
	return accepting, retrying, err
}

type partnerQuery interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func acceptingPartners(ctx context.Context, db partnerQuery, partners []pilot.Partner) ([]pilot.Partner, error) {
	ready := make([]pilot.Partner, 0, len(partners))
	if len(partners) == 0 {
		return ready, nil
	}
	rows, err := db.QueryContext(ctx, `SELECT partner_id,kind,telegram_id FROM pilot_recipients WHERE accepting=1`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type key struct {
		id, kind string
		chat     int64
	}
	active := map[key]bool{}
	for rows.Next() {
		var k key
		if err := rows.Scan(&k.id, &k.kind, &k.chat); err != nil {
			return nil, err
		}
		active[k] = true
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, p := range partners {
		if active[key{p.ID, p.Kind, p.TelegramID}] {
			ready = append(ready, p)
		}
	}
	return ready, nil
}

func (s *IntegrationRepo) AvailablePartners(ctx context.Context, partners []pilot.Partner) ([]pilot.Partner, error) {
	ready, err := acceptingPartners(ctx, s.DB, partners)
	if err != nil {
		return nil, err
	}
	// A parts shop only participates in a request addressed to a service.
	if !slices.ContainsFunc(ready, func(p pilot.Partner) bool { return p.Kind == "service" }) {
		ready = slices.DeleteFunc(ready, func(p pilot.Partner) bool { return p.Kind == "shop" })
	}
	return ready, nil
}
