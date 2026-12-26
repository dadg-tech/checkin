package store

import (
	"context"
	"reflect"
	"testing"

	"checkin/server/internal/bmwcover"
)

func TestNilStoreForwardingMethodsDoNotPanic(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	var s *Store
	if got := s.Dialect(); got != DialectSQLite {
		t.Fatalf("nil Dialect = %q, want %q", got, DialectSQLite)
	}
	if s.IsPostgres() {
		t.Fatal("nil IsPostgres = true")
	}
	if got := s.Target(); got != "" {
		t.Fatalf("nil Target = %q", got)
	}
	if got := s.Database(); got != nil {
		t.Fatalf("nil Database = %v", got)
	}
	s.SetOwnerTelegramID(42)
	s.SetCovers(bmwcover.Manifest{})
	if _, err := s.HealthCheck(ctx); err == nil || err.Error() != "database handle is nil" {
		t.Fatalf("nil HealthCheck error = %v", err)
	}
	if _, err := (&OpsRepo{}).HealthCheck(ctx); err == nil || err.Error() != "database handle is nil" {
		t.Fatalf("zero OpsRepo HealthCheck error = %v", err)
	}
}

func TestPilotStoreDoesNotExposeCarStore(t *testing.T) {
	t.Parallel()
	typ := reflect.TypeOf(PilotStore{})
	for i := 0; i < typ.NumField(); i++ {
		field := typ.Field(i)
		if field.Anonymous && field.IsExported() {
			t.Fatalf("PilotStore exposes embedded field %s", field.Name)
		}
	}
	if _, ok := typ.FieldByName("CarStore"); ok {
		t.Fatal("PilotStore exposes CarStore")
	}
}
