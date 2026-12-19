# Check a self-hosted garage

Run these checks on the Docker host, from the directory where you installed Check-in. They target the standard Compose service named `app`. Use the original Compose project name. No admin login or outgoing analytics connection is needed.

## Operator dashboard

```sh
./scripts/install.sh --check
./scripts/health.sh
```

The first command validates the configuration and shows the expected volume before startup. The second checks the running image, restart count, HTTP endpoint, database file, directory permissions, available storage and deletion registry. A successful HTTP response alone cannot prove your data is recoverable.

## Test an encrypted backup

Use a full `.tar.gz.age` backup and its matching age identity file. Do not send a key to a web page. The verifier requires the current account deletion registry on the live volume so deleted accounts stay deleted. If the registry is missing, recover it from a trusted current copy. Only initialize a registry for a new installation with no previous deletions.

```sh
./scripts/health.sh /secure/garage.tar.gz.age
./scripts/health.sh /secure/garage.tar.gz.age /secure/identity
```

With the archive alone, the check reports file age and fails if it is empty, missing, dated in the future or older than 24 hours. This is a daily backup policy. A copied file may have a new timestamp even when its contents are old.

With both files, a disposable container uses the running image, a read-only mount of the live volume, no network and a temporary in-memory directory. It reads the key from standard input, restores the archive in isolation, checks SQLite integrity and referenced uploads, then runs migrations. Leave enough free memory for the unpacked backup. A failed check exits nonzero. The script never switches the live database. Retain the separate upload encryption keys if enabled. A restore check cannot establish that every attachment is readable by your app.

Before moving devices or taking a backup, sync pending entries from each browser. The server cannot include unsent device data. Preserve the current deletion registry, private configuration and recovery keys separately from the archive.
