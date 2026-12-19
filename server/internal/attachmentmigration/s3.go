package attachmentmigration

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

type Target struct{ Endpoint, Bucket, Prefix string }

func (t Target) validate() error {
	u, err := url.Parse(t.Endpoint)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || t.Endpoint != "https://"+u.Host {
		return fmt.Errorf("expected HTTPS endpoint without credentials, path or query")
	}
	if !regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`).MatchString(t.Bucket) ||
		!regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_./-]*$`).MatchString(t.Prefix) || !fs.ValidPath(t.Prefix) {
		return fmt.Errorf("invalid bucket or dedicated prefix")
	}
	return nil
}

func (t Target) call(ctx context.Context, op string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	base := []string{"--no-cli-pager", "--no-cli-auto-prompt", "--output", "json", "--endpoint-url", t.Endpoint, "s3api", op, "--bucket", t.Bucket}
	out, err := exec.CommandContext(ctx, "aws", append(base, args...)...).Output()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	// Do not forward CLI diagnostics, which may include signed requests.
	if err != nil {
		return nil, fmt.Errorf("aws s3api %s: %w", op, err)
	}
	return out, nil
}

func (t Target) list(ctx context.Context) (map[string]int64, error) {
	prefix := t.Prefix + "/"
	data, err := t.call(ctx, "list-objects-v2", "--prefix", prefix)
	if err != nil {
		return nil, err
	}
	var result struct {
		Contents []struct {
			Key  string
			Size int64
		}
		IsTruncated                      bool
		NextToken, NextContinuationToken string
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return nil, err
	}
	if result.IsTruncated || result.NextToken != "" || result.NextContinuationToken != "" {
		return nil, fmt.Errorf("incomplete object list")
	}
	objects := make(map[string]int64)
	for _, o := range result.Contents {
		key, ok := strings.CutPrefix(o.Key, prefix)
		if !ok {
			return nil, fmt.Errorf("unexpected key outside prefix")
		}
		if _, exists := objects[key]; exists {
			return nil, fmt.Errorf("duplicate remote key %q", key)
		}
		objects[key] = o.Size
	}
	return objects, nil
}

func (t Target) copyMissing(ctx context.Context, e entry, data []byte, file string) error {
	if err := os.WriteFile(file, data, 0600); err != nil {
		return err
	}
	_, err := t.call(ctx, "put-object", "--key", t.Prefix+"/"+e.Key, "--body", file, "--if-none-match", "*")
	return err
}

func (t Target) verify(ctx context.Context, e entry, file string) error {
	if err := os.Remove(file); err != nil && !os.IsNotExist(err) {
		return err
	}
	if _, err := t.call(ctx, "get-object", "--key", t.Prefix+"/"+e.Key, file); err != nil {
		return err
	}
	info, err := os.Stat(file)
	if err != nil {
		return err
	}
	if info.Size() != e.Size {
		return fmt.Errorf("remote size mismatch")
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	if digest(data) != e.SHA256 {
		return fmt.Errorf("remote SHA-256 mismatch")
	}
	return nil
}
