package store

import "testing"

func TestUpgradePreservesExpenseLinks(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 77)
	car := migrationCar(t, db, 101).scope.CarID
	migrationExec(t, db, `INSERT INTO expenses(id,car_id,entry_date,category,amount_kopecks,source,comment,created_at,updated_at)
		VALUES (1,?1,'2024-04-07','other',5000,'photo','Шины','2024-04-07','2024-04-07'),
		(2,?1,'2024-04-07','other',1000,'manual','Шины','2024-04-07','2024-04-07')`, car)
	migrationExec(t, db, `UPDATE tire_sets SET purchase_expense_id=1,lifespan_km=40000,purchase_date='2024-04-07' WHERE car_id=? AND season='summer'`, car)
	migrationExec(t, db, `INSERT INTO attachments(car_id,expense_id,file_path,content_type,size_bytes,created_at)
		VALUES (?,1,'receipt.jpg','image/jpeg',100,'2024-04-07')`, car)
	for _, v := range []int64{82, 77, 82} {
		if v == 77 {
			if _, err := provider.DownTo(ctx, v); err != nil {
				t.Fatal(err)
			}
		} else if _, err := provider.UpTo(ctx, v); err != nil {
			t.Fatal(err)
		}
		assertMigrationForeignKeys(t, db)
		want := "tires"
		if v == 77 {
			want = "other"
		}
		if got := migrationValue[string](t, db, `SELECT e.category FROM expenses e JOIN attachments a ON a.expense_id=e.id AND a.car_id=e.car_id JOIN tire_sets t ON t.purchase_expense_id=e.id AND t.car_id=e.car_id WHERE e.car_id=? AND e.source='photo'`, car); got != want {
			t.Fatalf("schema %d: category %s, want %s", v, got, want)
		}
		if got := migrationValue[string](t, db, "SELECT category FROM expenses WHERE id=2"); got != "other" {
			t.Fatal("reclassified an ambiguous comment")
		}
	}
}

func TestExpenseUpgradeCanonicalizesOnlyNonFuelTankFlags(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 77)
	car := migrationCar(t, db, 111).scope.CarID
	migrationExec(t, db, `INSERT INTO expenses(car_id,entry_date,category,amount_kopecks,source,is_full_tank,created_at,updated_at)
	VALUES (?1,'2024-04-07','wash',5000,'manual',0,'2024-04-07','2024-04-07'),
	(?1,'2024-04-07','fuel',1000,'manual',0,'2024-04-07','2024-04-07')`, car)
	if _, err := provider.UpTo(t.Context(), 78); err != nil {
		t.Fatal(err)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM expenses WHERE car_id=? AND (
	(category='wash' AND is_full_tank=1 AND tank_status='full') OR
	(category='fuel' AND is_full_tank=0 AND tank_status='partial'))`, car); n != 2 {
		t.Fatalf("canonical rows = %d", n)
	}
}
