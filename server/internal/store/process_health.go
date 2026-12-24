package store

import "context"

func (s *OpsRepo) PublishProcessHealth(ctx context.Context, role, snapshot string) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO process_health(role_name,snapshot) VALUES (?,?)
        ON CONFLICT(role_name) DO UPDATE SET snapshot=excluded.snapshot`, role, snapshot)
	return err
}

func (s *OpsRepo) ProcessHealth(ctx context.Context, role string) (string, error) {
	var snapshot string
	err := s.DB.QueryRowContext(ctx, "SELECT snapshot FROM process_health WHERE role_name=?", role).Scan(&snapshot)
	return snapshot, err
}
