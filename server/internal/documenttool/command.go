package documenttool

import (
	"context"
	"os"
	"os/exec"
	"runtime"
	"time"
)

const workerArg = "checkin-document-tool"

// Command runs a local parser with a bounded lifetime. Linux re-execs Check-in
// to apply limits to the parser before it reads any document bytes.
func Command(ctx context.Context, binary string, args ...string) *exec.Cmd {
	if runtime.GOOS == "linux" {
		args = append([]string{workerArg, binary}, args...)
		binary = "/proc/self/exe"
	}
	cmd := exec.CommandContext(ctx, binary, args...)
	cmd.Env = []string{"OMP_THREAD_LIMIT=1"}
	for _, key := range []string{"PATH", "LANG", "LC_ALL", "TESSDATA_PREFIX"} {
		if value, ok := os.LookupEnv(key); ok {
			cmd.Env = append(cmd.Env, key+"="+value)
		}
	}
	cmd.WaitDelay = 2 * time.Second
	return cmd
}
