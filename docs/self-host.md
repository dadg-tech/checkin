# Self-host Check-in

Use a release checkout on Linux AMD64 or ARM64 with Bash, Docker Engine 28+, Compose 2.24+, jq and OpenSSL. Keep this directory in place. Compose uses its name to find the data volume.

For a new single-owner installation, the [NAS and HTTPS templates](../deploy/templates/README.md) support local disk storage or an integrated Caddy proxy with personal key sign-in.

## Start the garage

Run this command from the repository root.

```sh
./scripts/install.sh
```

The wizard starts the versioned GHCR image and waits for the health check. On first launch it prompts for one of two sign-in methods and creates `.env` with owner-only permissions:

- **Personal key** is the default for one owner. Open the new `.env` privately and store the value of `LOCAL_LOGIN_KEY` in a password manager. Paste the key into the sign-in form at [localhost](http://localhost:8080). Anyone with this key can access your garage. Never put it in a URL.
- **Telegram** requires a public HTTPS hostname. Register the callback shown by the wizard in BotFather. Have your numeric user ID, bot token and OIDC client credentials ready. Open your HTTPS address after setting up the proxy below.
- **DADG ID** is an optional third sign-in mode that the interactive prompt does not offer. Prepare `.env` with `DADG_ID_ISSUER`, `DADG_ID_CLIENT_ID` and `DADG_ID_REDIRECT_URL`, plus the optional signing key and passkey settings described in [auth.md](auth.md), then run `./scripts/install.sh --check` or `./scripts/install.sh`. It can be used alone or together with Telegram.

The wizard preserves an existing `.env` and skips the questions. If you prepared the file yourself, configure [a personal key](auth.md), [Telegram](../README.md) or DADG ID before starting. The installer stops if sign-in settings are missing or conflict. Edit the file privately and rerun the script to apply changes. Keep `DEV_ALLOW_BYPASS=0` and `COOKIE_SECURE=1`. To build from the current checkout instead, use `./scripts/install.sh --source`. Set `APP_ENTRY_PATH=/` (or your subpath) to control the default sign-in landing path when the app is mounted under a prefix.

For a remote machine without a public domain, forward the loopback port over SSH with `ssh -N -L 8080:127.0.0.1:8080 user@host`. Use [localhost](http://localhost:8080) on your own machine with personal key sign-in.

## Check an installation before changing it

From the checkout you plan to run, use `./scripts/install.sh --check` with your existing `.env`. This checks the Docker server and Compose versions, resolves the Compose configuration and checks the sign-in settings. It prints the expected garage volume and sign-in mode. It does not start services, test credentials, create volumes or verify their contents.

On an upgrade, compare that volume name with the one mounted at `/state` on your current container. Run this command from the **current** installation before stopping it.

```sh
docker inspect --format '{{range .Mounts}}{{if eq .Destination "/state"}}{{.Name}}{{end}}{{end}}' "$(docker compose ps -q app)"
```

If the names differ, stop the upgrade. Use the original directory and Compose project name. An empty garage after changing directories can mean Compose has selected a new volume. Keep both volumes until you locate the original data.

## HTTPS reverse proxy

Point a DNS record at the host and allow inbound TCP ports 80 and 443. Keep port 8080 bound to loopback. For Caddy running directly on the host, replace the example domain in this Caddyfile and reload Caddy.

```caddyfile
garage.example.org {
    @internal path /api/v1/health/deep /api/v1/metrics
    respond @internal 404
    reverse_proxy 127.0.0.1:8080 {
        header_up X-Forwarded-For {remote_host}
    }
}
```

Set `APP_PUBLIC_URL=https://garage.example.org` in `.env` with your own hostname and rerun the installer. Check `https://garage.example.org/api/v1/health` and sign in over HTTPS. For remote MCP, the proxy must share the application's loopback interface. Use the [separate Caddy deployment](../deploy/selfhost/compose.yaml) for that configuration. It requires Telegram settings and has its own storage configuration.

## Raspberry Pi

Use a 64-bit OS. Check that `uname -m` reports `aarch64`. Follow the same installer steps above. Docker selects the ARM64 image automatically. Prefer an SSD for the SQLite database and attachments. Use the SSH tunnel above from another computer on your network. A 32-bit OS cannot run this image.

## Check for updates

Run `./scripts/check-update.sh` with curl and jq installed. It compares the installer's pinned version with public GitHub releases, including betas. Pass an explicit version such as `./scripts/check-update.sh 0.1.0` for a different installation. The check runs only on request and never modifies the installation.

## Upgrade in place

1. Read the [changelog](../CHANGELOG.md) and record the current release, Compose project name and mounted volume. Keep your existing sign-in method.
2. Stop writes with `docker compose stop app`. Back up the entire garage volume, private `.env` and any separate encryption keys. Confirm the backup is readable before continuing.
3. Check out the desired release tag in the same directory. Run [the preflight](#check-an-installation-before-changing-it) and compare volume names.
4. Run `./scripts/install.sh` for the pinned image or `./scripts/install.sh --source` for a local build. Verify sign-in, vehicle history and an attachment before resuming writes.

If preflight fails before any upgrade, return to the original checkout and use `docker compose start app` to resume. If a new version has already started, stop it and preserve the current data. Restore the matching pre-upgrade backup and configuration before starting the old version. Rolling back the image alone cannot undo a database migration.
