-- +goose Up
ALTER TABLE cars ADD COLUMN onboarding_state TEXT;

-- +goose Down
ALTER TABLE cars DROP COLUMN onboarding_state;
