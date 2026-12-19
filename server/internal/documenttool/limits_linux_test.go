package documenttool

import (
	"os/exec"
	"testing"
)

func TestLinuxDocumentLimits(t *testing.T) {
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("bash required to inspect process limits")
	}
	t.Setenv("TEST_APP_CREDENTIAL", "private")
	t.Setenv("LANG", "C")
	t.Setenv("LC_ALL", "C")
	cmd := Command(t.Context(), bash, "-ec", `
		test -z "${TEST_APP_CREDENTIAL:-}"
		test "$(ulimit -t)" = 12
		test "$(ulimit -v)" = 524288
		test "$(ulimit -f)" = 16384
		if error=$( { : > /dev/tcp/127.0.0.1/9; } 2>&1 ); then
			exit 1
		fi
		case "$error" in
			*"Operation not permitted"*) ;;
			*) echo "$error"; exit 1 ;;
		esac
	`)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("document tool: %v\n%s", err, output)
	}
}
