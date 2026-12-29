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
	if readType.NumMethod() != len(allowedReadMethods) {
		t.Errorf("read port has %d methods, allowlist has %d", readType.NumMethod(), len(allowedReadMethods))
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

func TestGarageCarWritePortMethodLimits(t *testing.T) {
	t.Parallel()
	for _, port := range []reflect.Type{
		reflect.TypeFor[mcpCarWriteStore](),
		reflect.TypeFor[mcpExpenseWriteStore](),
		reflect.TypeFor[mcpPassportWriteStore](),
		reflect.TypeFor[mcpRecordsWriteStore](),
		reflect.TypeFor[mcpManagementWriteStore](),
		reflect.TypeFor[mcpImportWriteStore](),
		reflect.TypeFor[mcpAttachmentWriteStore](),
	} {
		if count := port.NumMethod(); count > 25 {
			t.Errorf("%s has %d methods, want at most 25", port.Name(), count)
		}
	}
}
