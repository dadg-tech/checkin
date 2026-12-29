package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"unicode/utf8"

	"checkin/server/internal/domain"
)

const telemetryConnectorColumns = `id, car_id, provider, label, config_encrypted, enabled,
	last_sync_at, last_error, created_at, updated_at`

func scanTelemetryConnector(row scanner) (domain.TelemetryConnector, string, error) {
	var connector domain.TelemetryConnector
	var provider string
	var config string
	var enabled int
	var lastSync sql.NullString
	err := row.Scan(&connector.ID, &connector.CarID, &provider, &connector.Label, &config,
		&enabled, &lastSync, &connector.LastError, &connector.CreatedAt, &connector.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return connector, "", ErrNotFound
	}
	if err != nil {
		return connector, "", err
	}
	connector.Provider = domain.TelemetryConnectorProvider(provider)
	connector.Enabled = enabled != 0
	connector.HasCredentials = config != ""
	if lastSync.Valid {
		value := lastSync.String
		connector.LastSyncAt = &value
	}
	return connector, config, nil
}

func (s *CarRepo) TelemetryConnectors(ctx context.Context) ([]domain.TelemetryConnector, error) {
	rows, err := s.DB.QueryContext(ctx, `
		SELECT `+telemetryConnectorColumns+` FROM telemetry_connectors
		WHERE car_id = ? ORDER BY id DESC`, s.scope.CarID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	connectors := make([]domain.TelemetryConnector, 0)
	for rows.Next() {
		connector, _, err := scanTelemetryConnector(rows)
		if err != nil {
			return nil, err
		}
		connectors = append(connectors, connector)
	}
	return connectors, rows.Err()
}

func (s *CarRepo) TelemetryConnector(ctx context.Context, id int64) (domain.TelemetryConnector, string, error) {
	return scanTelemetryConnector(s.DB.QueryRowContext(ctx, `
		SELECT `+telemetryConnectorColumns+` FROM telemetry_connectors
		WHERE car_id = ? AND id = ?`, s.scope.CarID, id))
}

func (s *CarRepo) CreateTelemetryConnector(ctx context.Context, input domain.TelemetryConnectorInput, configEncrypted string) (domain.TelemetryConnector, error) {
	if err := input.NormalizeAndValidate(); err != nil {
		return domain.TelemetryConnector{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.TelemetryConnector{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.TelemetryConnector{}, err
	}
	enabled := 0
	if input.EnabledValue() {
		enabled = 1
	}
	stamp := domain.Timestamp()
	connector, _, err := scanTelemetryConnector(tx.QueryRowContext(ctx, `
		INSERT INTO telemetry_connectors (car_id, provider, label, config_encrypted, enabled,
		    last_error, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, '', ?, ?)
		RETURNING `+telemetryConnectorColumns,
		s.scope.CarID, input.Provider, input.Label, configEncrypted, enabled, stamp, stamp))
	if err != nil {
		return domain.TelemetryConnector{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.TelemetryConnector{}, err
	}
	return connector, nil
}

func (s *CarRepo) DeleteTelemetryConnector(ctx context.Context, id int64) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM telemetry_connectors WHERE car_id = ? AND id = ?`, s.scope.CarID, id)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

// RecordTelemetryConnectorSync records a successful sync when syncedAt is set,
// or keeps the previous last_sync_at and stores the failure message otherwise.
func (s *CarRepo) RecordTelemetryConnectorSync(ctx context.Context, id int64, syncedAt *string, lastError string) (domain.TelemetryConnector, error) {
	lastError = strings.TrimSpace(lastError)
	if utf8.RuneCountInString(lastError) > 500 {
		lastError = string([]rune(lastError)[:500])
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.TelemetryConnector{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.TelemetryConnector{}, err
	}
	stamp := domain.Timestamp()
	var connector domain.TelemetryConnector
	if syncedAt != nil {
		connector, _, err = scanTelemetryConnector(tx.QueryRowContext(ctx, `
			UPDATE telemetry_connectors SET last_sync_at = ?, last_error = ?, updated_at = ?
			WHERE car_id = ? AND id = ? RETURNING `+telemetryConnectorColumns,
			*syncedAt, lastError, stamp, s.scope.CarID, id))
	} else {
		connector, _, err = scanTelemetryConnector(tx.QueryRowContext(ctx, `
			UPDATE telemetry_connectors SET last_error = ?, updated_at = ?
			WHERE car_id = ? AND id = ? RETURNING `+telemetryConnectorColumns,
			lastError, stamp, s.scope.CarID, id))
	}
	if err != nil {
		return domain.TelemetryConnector{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.TelemetryConnector{}, err
	}
	return connector, nil
}
