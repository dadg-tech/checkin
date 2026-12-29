package garagemcp

import (
	"reflect"
	"testing"
)

func TestGarageCarReadPortExcludesMutations(t *testing.T) {
	t.Parallel()
	readType := reflect.TypeOf((*garageCarReadStore)(nil)).Elem()
	fullType := reflect.TypeOf((*garageCarStore)(nil)).Elem()
	if readType.NumMethod() >= fullType.NumMethod() {
		t.Fatalf("read port has %d methods, full port has %d", readType.NumMethod(), fullType.NumMethod())
	}
	allowedReadMethods := map[string]bool{
		"Car":               true,
		"CarPassport":       true,
		"CompareExpenses":   true,
		"Currency":          true,
		"ExpensesForExport": true,
		"ForecastAt":        true,
		"FuelHistory":       true,
		"Inspections":       true,
		"Issues":            true,
		"MCPImportStatus":   true,
		"MCPRecordHistory":  true,
		"Maintenance":       true,
		"MarketWatch":       true,
		"MonthlyExpenses":   true,
		"PartsPlan":         true,
		"PendingReminders":  true,
		"Readings":          true,
		"Search":            true,
		"ServiceBook":       true,
		"ServiceMap":        true,
		"SummaryForPeriod":  true,
		"Symptoms":          true,
		"TimelinePage":      true,
		"Tires":             true,
		"Warranties":        true,
	}
	for i := 0; i < readType.NumMethod(); i++ {
		name := readType.Method(i).Name
		if !allowedReadMethods[name] {
			t.Fatalf("read port includes unallowlisted method %s; review read-only safety before adding", name)
		}
	}
	if got := reflect.TypeOf(readCar).In(1); got != readType {
		t.Fatalf("readCar car parameter = %v, want %v", got, readType)
	}
}
