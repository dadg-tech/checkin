# Check a self-hosted garage

Run these checks on the Docker host, from the directory where you installed Check-in. They target the standard Compose service named `app`. Use the original Compose project name. No admin login or outgoing analytics connection is needed.

## Operator dashboard

```sh
./scripts/install.sh --check
./scripts/health.sh
```

The first command validates the configuration and shows the expected volume before startup. The second checks the running image, restart count, HTTP endpoint, SQLite readiness, database file, directory permissions, available storage and deletion registry. A successful HTTP response alone cannot prove your data is recoverable.

## Test an encrypted backup

Use a full `.tar.gz.age` backup and its matching age identity file. Do not send a key to a web page. The verifier requires the current account deletion registry on the live volume so deleted accounts stay deleted. If the registry is missing, recover it from a trusted current copy. Only initialize a registry for a new installation with no previous deletions.

On a **new garage only**, if the dashboard reports an absent registry, initialize it once using the same image and data volume. Stop writes before initialization. Never create an empty registry to replace a lost one.

```sh
(
  set -e
  app=$(docker compose ps -q app)
  image=$(docker inspect --format '{{.Image}}' "$app")
  docker compose stop app
  trap 'docker compose start app' EXIT
  docker run --rm --network none --volumes-from "$app" "$image" account-deletion init
)
```

To create a full backup, put a post-quantum age **public recipient** in `CHECKIN_BACKUP_RECIPIENTS` in your shell. Keep the identity file outside the repository. Use a private destination on the host and a new filename for each backup.

```sh
(
  set -euC
  umask 077
  docker compose exec -T -e CHECKIN_BACKUP_RECIPIENTS="${CHECKIN_BACKUP_RECIPIENTS:?}" app checkin backup - > /secure/garage.tar.gz.age
)
```

Check the archive after the command succeeds. A failed export may leave a partial file.

```sh
./scripts/health.sh /secure/garage.tar.gz.age
./scripts/health.sh /secure/garage.tar.gz.age /secure/identity
```

With the archive alone, the check reports file age and fails if it is empty, missing, dated in the future or older than 24 hours. This is a daily backup policy. A copied file may have a new timestamp even when its contents are old.

With both files, a disposable container uses the running image, a read-only mount of the live volume, no network and a temporary in-memory directory. It reads the key from standard input, restores the archive in isolation, checks SQLite integrity and referenced uploads, then runs migrations. Leave enough free memory for the unpacked backup. A failed check exits nonzero. The script never switches the live database. Retain the separate upload encryption keys if enabled. A restore check cannot establish that every attachment is readable by your app.

Before moving devices or taking a backup, sync pending entries from each browser. The server cannot include unsent device data. Preserve the current deletion registry, private configuration and recovery keys separately from the archive.
