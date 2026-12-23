package store

import "testing"

// installFaultTrigger aborts a specific write so the test can verify rollback.
func installFaultTrigger(t *testing.T, db *Store, name, table, event, condition string) func() {
	t.Helper()
	when := ""
	if condition != "" {
		when = " WHEN (" + condition + ")"
	}
	trigger := "CREATE TRIGGER " + name + " BEFORE " + event + " ON " + table
	if db.IsPostgres() {
		migrationExec(t, db, "CREATE FUNCTION "+name+"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected write failure'; END; $$")
		migrationExec(t, db, trigger+" FOR EACH ROW"+when+" EXECUTE FUNCTION "+name+"()")
		return func() {
			t.Helper()
			migrationExec(t, db, "DROP TRIGGER "+name+" ON "+table)
			migrationExec(t, db, "DROP FUNCTION "+name+"()")
		}
	}
	migrationExec(t, db, trigger+when+" BEGIN SELECT RAISE(ABORT, 'injected write failure'); END")
	return func() {
		t.Helper()
		migrationExec(t, db, "DROP TRIGGER "+name)
	}
}
