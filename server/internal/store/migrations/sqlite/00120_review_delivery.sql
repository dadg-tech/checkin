-- +goose Up
ALTER TABLE review_orders ADD COLUMN sandbox INTEGER NOT NULL DEFAULT 1 CHECK (sandbox IN (0,1));
ALTER TABLE review_orders ADD COLUMN amount_kopecks BIGINT NOT NULL DEFAULT 0 CHECK (amount_kopecks >= 0);
ALTER TABLE review_orders ADD COLUMN refunded_kopecks BIGINT NOT NULL DEFAULT 0 CHECK (refunded_kopecks >= 0 AND refunded_kopecks <= amount_kopecks);
ALTER TABLE review_orders ADD COLUMN claim_until BIGINT NOT NULL DEFAULT 0;
ALTER TABLE review_orders ADD COLUMN reconcile_after BIGINT NOT NULL DEFAULT 0;
CREATE INDEX review_orders_reconcile ON review_orders(reconcile_after, id) WHERE payment_id IS NOT NULL AND status <> 'canceled';

-- +goose Down
ALTER TABLE review_orders DROP COLUMN sandbox;
DROP INDEX review_orders_reconcile;
ALTER TABLE review_orders DROP COLUMN reconcile_after;
ALTER TABLE review_orders DROP COLUMN claim_until;
ALTER TABLE review_orders DROP COLUMN refunded_kopecks;
ALTER TABLE review_orders DROP COLUMN amount_kopecks;
