# Self-host Check-in

Use a release checkout on Linux AMD64 or ARM64 with Bash, Docker Engine 28+, Compose 2.24+ and OpenSSL. Keep this directory in place. Compose uses its name to find the data volume.

## Start the garage

Run this command from the repository root.

```sh
./scripts/install.sh
```

The wizard starts the versioned GHCR image and waits for the health check. Choose a sign-in method on first launch.

- **Personal key** is the default for one owner. Open the new `.env` privately and store the value of `LOCAL_LOGIN_KEY` in a password manager. Paste the key into the sign-in form at [localhost](http://localhost:8080). Anyone with this key can access your garage. Never put it in a URL.
- **Telegram** requires a public HTTPS hostname. Register the callback shown by the wizard in BotFather. Have your numeric user ID, bot token and OIDC client credentials ready. Open your HTTPS address after setting up the proxy below.

The wizard creates `.env` with owner-only permissions. It preserves an existing file and skips the questions, including when the file is an unconfigured copy of the example. Edit that file privately and rerun the script to apply changes. Keep `DEV_ALLOW_BYPASS=0` and `COOKIE_SECURE=1`. To build from the current checkout instead, use `./scripts/install.sh --source`.

For a remote machine without a public domain, forward the loopback port over SSH with `ssh -N -L 8080:127.0.0.1:8080 user@host`. Use [localhost](http://localhost:8080) on your own machine with personal key sign-in.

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

Set `APP_PUBLIC_URL=https://garage.example.org` in `.env` with your own hostname and rerun the installer. Check `https://garage.example.org/api/v1/health` and sign in over HTTPS. For remote MCP, the proxy must share the application's loopback interface. Use the [separate Caddy deployment](../ops/selfhost/compose.yaml) for that configuration. It requires Telegram settings and has its own storage configuration.

## Raspberry Pi

Use a 64-bit OS. Check that `uname -m` reports `aarch64`. Follow the same installer steps above. Docker selects the ARM64 image automatically. Prefer an SSD for the SQLite database and attachments. Use the SSH tunnel above from another computer on your network. A 32-bit OS cannot run this image.

## Check for updates

Run `./scripts/check-update.sh` with curl and jq installed. It compares the installer's pinned version with public GitHub releases, including betas. Pass an explicit version such as `./scripts/check-update.sh 0.1.0` for a different installation. The check runs only on request and never modifies the installation.

Before upgrading, read the [changelog](../CHANGELOG.md), stop the app with `docker compose down` and back up both the `garage` volume and your private `.env`. Keep the volume when stopping. Check out the desired release tag in the same directory and run the installer again. Verify sign-in and your records. If an upgrade migrated the database, restore the matching backup before rolling back the application.
