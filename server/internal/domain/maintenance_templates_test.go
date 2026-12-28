package domain_test

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestMaintenanceTemplateCatalogCoversTopMakes(t *testing.T) {
	t.Parallel()
	catalogs := domain.MaintenanceTemplateCatalogs()
	if len(catalogs) < 15 {
		t.Fatalf("catalog count = %d, want at least 15 makes", len(catalogs))
	}
	aliases := []string{
		"BMW", "VW", "Volkswagen", "Audi", "Skoda", "Toyota", "Lexus", "Hyundai", "Kia",
		"Mercedes", "Mercedes-Benz", "Geely", "Chery", "Haval", "Mazda", "Nissan",
		"Honda", "Subaru", "Volvo", "Lada", "ВАЗ",
	}
	for _, alias := range aliases {
		catalog, ok := domain.MaintenanceTemplateCatalogForMake(alias)
		if !ok || catalog.Make == "" || len(catalog.Templates) < 5 {
			t.Fatalf("make %q catalog = %+v, ok=%v", alias, catalog, ok)
		}
		for _, template := range catalog.Templates {
			if template.Kind != domain.MaintenanceService || template.Title == "" ||
				template.NormalIntervalMonths < 1 || template.NormalIntervalMonths > 120 ||
				template.NormalIntervalKm < 100 || template.NormalIntervalKm > 500000 ||
				template.SevereIntervalMonths < 1 || template.SevereIntervalMonths > 120 ||
				template.SevereIntervalKm < 100 || template.SevereIntervalKm > 500000 ||
				template.SevereIntervalMonths > template.NormalIntervalMonths ||
				template.SevereIntervalKm > template.NormalIntervalKm {
				t.Fatalf("invalid template %q for %s: %+v", template.Title, catalog.Make, template)
			}
		}
	}
	if _, ok := domain.MaintenanceTemplateCatalogForMake("UnknownMake"); ok {
		t.Fatal("unknown make matched catalog")
	}
}

func TestApplyMaintenanceTemplateNormalSevereAndIdempotency(t *testing.T) {
	t.Parallel()
	normal, skipped, err := domain.ApplyMaintenanceTemplate("bmw", false, nil)
	if err != nil || len(skipped) != 0 || len(normal) < 5 {
		t.Fatalf("normal plan = %d items, skipped %v, err %v", len(normal), skipped, err)
	}
	severe, _, err := domain.ApplyMaintenanceTemplate("BMW", true, nil)
	if err != nil || len(severe) != len(normal) {
		t.Fatalf("severe plan = %d items, err %v", len(severe), err)
	}
	oilNormal, oilSevere := normal[0], severe[0]
	if oilNormal.Title != "Замена моторного масла и фильтра" || oilNormal.IntervalMonths == nil || *oilNormal.IntervalMonths != 12 || *oilNormal.IntervalKm != 15000 ||
		oilSevere.IntervalMonths == nil || *oilSevere.IntervalMonths != 6 || *oilSevere.IntervalKm != 7500 ||
		oilNormal.Notes == "" {
		t.Fatalf("oil intervals normal=%+v severe=%+v", oilNormal, oilSevere)
	}
	existing := []string{"  замена моторного масла и фильтра ", "Замена воздушного фильтра"}
	remaining, skipped, err := domain.ApplyMaintenanceTemplate("BMW", false, existing)
	if err != nil || len(remaining) != len(normal)-2 || len(skipped) != 2 {
		t.Fatalf("idempotent plan: remaining=%d skipped=%v err=%v", len(remaining), skipped, err)
	}
	allTitles := make([]string, 0, len(normal))
	for _, item := range normal {
		allTitles = append(allTitles, item.Title)
	}
	again, skipped, err := domain.ApplyMaintenanceTemplate("BMW", false, allTitles)
	if err != nil || len(again) != 0 || len(skipped) != len(normal) {
		t.Fatalf("repeat plan: created=%d skipped=%d err=%v", len(again), len(skipped), err)
	}
	_, _, err = domain.ApplyMaintenanceTemplate("NoSuchMake", false, nil)
	var validation *domain.ValidationError
	if !errors.As(err, &validation) || validation.Field != "make" {
		t.Fatalf("unknown make error = %v", err)
	}
}
