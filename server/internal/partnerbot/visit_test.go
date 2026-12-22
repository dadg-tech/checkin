package partnerbot

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"checkin/server/internal/pilot"
	"checkin/server/internal/storetest"
)

func TestDetailingVisitThroughPartnerChat(t *testing.T) {
	t.Parallel()
	// synctest.Test isolates timers in a fake-clock bubble, which forbids TCP socket timers from pgx.
	db := storetest.OpenSQLite(t, filepath.Join(t.TempDir(), "garage.sqlite"))
	ctx := t.Context()
	owner, err := db.EnsureUserWithDefaultCar(ctx, 10001, "Владелец")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	partners := []pilot.Partner{care}
	b, err := New("123:test", partners, db)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.BindPartners(ctx, partners, 123); err != nil {
		t.Fatal(err)
	}
	activate := message(care, "/ready")
	activate.Message.ID = 1
	b.handle(ctx, activate, func(_ context.Context, _ int64, text, _ string) error {
		if !strings.Contains(text, "открыт") {
			t.Fatal(text)
		}
		return nil
	})
	car := db.ForCar(scope)
	visits := car.Pilot(partners)
	r, _, err := visits.Create(ctx, pilot.Draft{Kind: "detailing", Class: "Седан", Partners: []string{care.ID}}, "detail")
	if err != nil {
		t.Fatal(err)
	}
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		var seq int64
		chat := func(cmd string) string {
			t.Helper()
			seq++
			u := message(care, cmd)
			u.ID = seq
			var reply string
			b.handle(ctx, u, func(_ context.Context, id int64, text, template string) error {
				if id != care.TelegramID {
					t.Fatalf("misdirected reply to %d", id)
				}
				reply += text + template
				return nil
			})
			return reply
		}
		if text := chat("/requests"); !strings.Contains(text, "Седан") || !strings.Contains(text, "/care") {
			t.Fatal(text)
		}
		date := pilot.Now()[:10]
		if text := chat(fmt.Sprintf("/care %d %sT05:00 3200,15 20 1 Защита кузова", r.ID, date)); !strings.Contains(text, "отправлено") {
			t.Fatal(text)
		}
		list, err := visits.Requests(ctx)
		if err != nil || len(list) != 1 || len(list[0].Options) != 1 || list[0].Options[0].Total != 320015 || list[0].Offers[0].Discount != 20 {
			t.Fatalf("offers %+v %v", list, err)
		}
		if _, err = visits.Action(ctx, r.ID, "book", list[0].Options[0], pilot.Confirm{}); err != nil {
			t.Fatal(err)
		}
		time.Sleep(3 * time.Hour)
		if text := chat(fmt.Sprintf("/report %d %s 3200,15 12 Керамика", r.ID, date)); !strings.Contains(text, "на подтверждение") {
			t.Fatal(text)
		}
		list, err = visits.Requests(ctx)
		if err != nil || list[0].Report == nil || list[0].Report.Details != "Керамика" {
			t.Fatalf("report %+v %v", list, err)
		}
		done, err := visits.Action(ctx, r.ID, "confirm", pilot.Option{}, pilot.Confirm{Report: *list[0].Report})
		if err != nil {
			t.Fatal(err)
		}
		warranties, err := car.Warranties(ctx, date)
		if err != nil || len(warranties) != 1 || *warranties[0].ServiceLogID != done.LogID || warranties[0].Months != 12 {
			t.Fatalf("warranty %+v %v", warranties, err)
		}
	})
}
