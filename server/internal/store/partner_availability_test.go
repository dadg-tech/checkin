package store

import (
	"database/sql"
	"errors"
	"testing"

	"checkin/server/internal/pilot"
)

func TestPilotRecipientStatus(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 11)
	service, shop := testPartners[0], testPartners[1]
	partners := []pilot.Partner{service, shop}
	enablePartnerList(t, db, partners)
	visits := car.Pilot(partners)
	today := pilot.Now()[:10]
	itemID := insertPlanItem(t, car, "Замена масла", &today, nil, nil)
	request, _, err := visits.Create(ctx, pilot.Draft{
		Kind: "maintenance", SourceID: itemID, Partners: []string{service.ID},
		Needs: []pilot.Need{{Name: "Масло", Quantity: 4000, Unit: "ml"}},
	}, "status")
	if err != nil {
		t.Fatal(err)
	}

	accepting, retrying, err := db.PilotRecipientStatus(ctx, service.ID, service.Kind, service.TelegramID, 10)
	if err != nil || !accepting || retrying != 0 {
		t.Fatalf("accepting = %v, retrying = %d, err = %v", accepting, retrying, err)
	}
	accepting, retrying, err = db.PilotRecipientStatus(ctx, shop.ID, shop.Kind, shop.TelegramID, 10)
	if err != nil || !accepting || retrying != 0 {
		t.Fatalf("shop accepting = %v, retrying = %d, err = %v", accepting, retrying, err)
	}
	if _, err := db.DB.ExecContext(ctx, "UPDATE pilot_notifications SET retries=1 WHERE request_id=? AND partner_id=?", request.ID, service.ID); err != nil {
		t.Fatal(err)
	}
	if _, retrying, err = db.PilotRecipientStatus(ctx, service.ID, service.Kind, service.TelegramID, 10); err != nil || retrying != 1 {
		t.Fatalf("retrying = %d, err = %v", retrying, err)
	}
	if _, _, err := db.PilotRecipientStatus(ctx, service.ID, service.Kind, service.TelegramID, 99); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("unknown bot: err = %v", err)
	}
}
