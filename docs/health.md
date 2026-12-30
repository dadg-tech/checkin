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

To delete one account, verify the request, stop the app and run the same image with `account-deletion confirm` (add `-i` to `docker run`). Pass one identity on stdin: a Telegram user ID, or `dadg:` followed by the DADG ID subject for an account that signs in without Telegram. If a file could not be removed, run `account-deletion retry`.

Full backups require the source instance’s current deletion registry. Every v2 restore checks that the supplied registry matches the backup’s registry identity and includes all recorded deletion cutoffs. If an older v2 archive lacks a registry identity, take a fresh backup with the current registry.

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

With both files, a disposable container uses the running image, a read-only mount of the live volume, no network and a temporary in-memory directory. It reads the key from standard input, restores the archive in isolation, checks SQLite integrity and referenced uploads, then runs migrations. Leave enough free memory for the unpacked backup. A failed check exits nonzero. The script never switches the live database. This check leaves upload encryption keys unverified. Before moving hosts, run the isolated `--new-instance` restore below with all required upload encryption keys.

Before moving devices or taking a backup, sync pending entries from each browser. The server cannot include unsent device data. Preserve the current deletion registry, private configuration and recovery keys separately from the archive.

## Move a complete instance to a new host

Restore only archives from a trusted source. This operator command transfers **all accounts** together. The full archive contains the SQLite database, vehicle settings, expense history, internal links, attachments, photos and other uploaded files. It can include unreferenced uploads. Treat it as private. Sessions, access tokens, inbound email addresses, public share links, outstanding invitations and active family grants are invalidated. Reconnect integrations and grant access again on the destination. Keep deployment configuration, identity-provider settings and keys separately.

1. Sync pending browser records and stop writes on the source. Confirm the source has its authoritative `account-deletions.json`. Create a fresh full `.tar.gz.age` backup with the current CLI. When the app is stopped, use a one-off container with its data volume mounted, or run `checkin backup /secure/garage.tar.gz.age` with the source `DATA_DIR` and `CHECKIN_BACKUP_RECIPIENTS` configured. A database-only archive lacks attachments. Older version 1 archives can still use the ordinary recovery command. For migration, use the current backup command on the stopped source to create a version 2 archive with file hashes.
2. Transfer the archive privately. Supply the current deletion registry (mode 0600), matching age identity and any upload key ring through a separate secure channel. Keep historical upload keys. A more recent registry can remove accounts deleted after the backup. An archive cannot detect deletions made after it was created if you supply an outdated copy.
3. On Linux or macOS, use the same or a newer Check-in release with a trusted, private **existing parent directory** on a filesystem supporting atomic no-replace rename. Choose a new child path for `DATA_DIR`. Even an empty existing directory will be refused. For a container, mount the parent directory, then use a new child path inside it. Keep the destination isolated from outbound integrations during verification.

```sh
# Run on the destination with the Check-in CLI. Omit this export for plaintext uploads.
export UPLOAD_ENCRYPTION_KEYS_FILE=/secure/upload-keys
DATA_DIR=/srv/checkin/recovered \
CHECKIN_BACKUP_IDENTITY_FILE=/secure/identity \
checkin restore --new-instance \
  --deletion-registry /secure/account-deletions.json \
  /secure/garage.tar.gz.age
```

The CLI stages the restore beside the destination. It checks the encrypted archive, file inventory and SHA-256 hashes, SQLite integrity, supported schema, deletion history, foreign keys, referenced files and upload encryption keys. It upgrades the database and replays deletions before publishing the directory in one rename. Budget space for temporary database copies and extracted uploads. The archive allows 128 MiB per file, 512 MiB total, a 16 MiB manifest and 100,000 data files including the database. The command refuses plaintext, replacement and unsupported destination filesystems.

4. Start the isolated destination with the recovered `DATA_DIR`, matching upload keys and original identity-provider configuration. Check owner sign-in, vehicle count, currencies, linked expenses and several attachments. Verify revoked links no longer work. Keep the source stopped and intact until verification succeeds. Switch traffic only after confirming the restored records. If verification fails, leave the destination isolated and resume the original instance.
