-- +goose Up
DELETE FROM dossier_shares;
UPDATE garage_member_invites SET code = 'retired:' || id,
    revoked_at = CASE WHEN redeemed_at IS NULL THEN coalesce(revoked_at, CURRENT_TIMESTAMP) ELSE revoked_at END;
UPDATE beta_invites SET code = 'retired:' || id,
    revoked_at = CASE WHEN redeemed_at IS NULL THEN coalesce(revoked_at, CURRENT_TIMESTAMP) ELSE revoked_at END;

-- +goose Down
DELETE FROM dossier_shares;
UPDATE garage_member_invites SET revoked_at = CURRENT_TIMESTAMP WHERE redeemed_at IS NULL AND revoked_at IS NULL;
UPDATE beta_invites SET revoked_at = CURRENT_TIMESTAMP WHERE redeemed_at IS NULL AND revoked_at IS NULL;
