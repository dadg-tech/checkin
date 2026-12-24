# Single-owner deployment templates

Use these templates for a **new, private garage** on a Linux AMD64 or ARM64 host with Docker Engine 28+, Compose 2.24+, Bash and OpenSSL. Both run a versioned Check-in image with [personal key sign-in](../../docs/auth.md). For separate Telegram users, follow [the installer guide](../../docs/self-host.md).

| Template | Access | Storage |
| --- | --- | --- |
| [NAS](nas.yaml) | Localhost or an SSH tunnel | A directory on the NAS's own disk |
| [HTTPS](https.yaml) | Your domain through Caddy, including remote MCP | A Docker volume for the garage and separate volumes for certificates and proxy state |

These templates use separate Compose projects. Switching between them or from the installer can open an empty garage. Keep the original project, volumes and keys until you have verified a migration. Run one instance per database.

## Prepare a fresh installation

Use a published release checkout. Start in the repository root and choose **one** template. Keep the checkout intact so Compose can read the shared service and Caddyfile. The following Bash commands create a private configuration file and refuse to overwrite it.

```bash
cd deploy/templates
(
  set -eC
  umask 077
  version=$(../../scripts/install.sh --version)
  key=$(openssl rand -hex 32)
  printf 'CHECKIN_VERSION=%s\nLOCAL_LOGIN_KEY=%s\n' "$version" "$key" > .env
)
```

If creation fails, stop and check the existing file. Open `.env` privately and copy the key into a password manager. Anyone with the key has access to your garage. Never publish this file, pass the key in a URL or share the output of an unredacted Compose configuration. Keep the environment variables in this file out of your shell profile, where they could override it.

## NAS with local storage

Create a new directory on a local filesystem with SQLite locking support. Keep it outside the checkout and shared folders. Avoid SMB and NFS mounts for the live database. Replace the path below with your own. The app runs as UID and GID 10001.

```bash
sudo install -d -m 0700 -o 10001 -g 10001 /srv/checkin-state
printf 'CHECKIN_STATE=/srv/checkin-state\n' >> .env
docker compose -f nas.yaml config --quiet
docker compose -f nas.yaml up -d --wait
```

Open [localhost](http://localhost:8080/) on the host. For another computer, run `ssh -N -L 8080:127.0.0.1:8080 user@nas` there and open the same URL. Sign in using the key. Leave the port bound to loopback.

## HTTPS with Caddy

Point your DNS hostname at the host and allow inbound TCP 80 and 443. UDP 443 is optional for HTTP/3. Use a dedicated hostname. Replace the example with your domain, without a scheme, port or path.

```bash
printf 'CHECKIN_DOMAIN=garage.example.org\n' >> .env
docker compose -f https.yaml config --quiet
docker compose -f https.yaml up -d --wait
curl -fsS https://garage.example.org/api/v1/health
```

Allow time for certificate issuance before checking the URL. Open your HTTPS domain and sign in with the key. Only Caddy publishes ports. The application listens on the shared loopback interface for the [MCP endpoint](../../shared/api-contract.md#mcp-endpoints). The proxy blocks metrics and deep health routes.

## Stop, back up and upgrade

Run commands from `deploy/templates` with the same file as before, replacing `nas.yaml` with `https.yaml` for Caddy.

1. Stop writes with `docker compose -f nas.yaml stop`. Back up the entire NAS state directory or the HTTPS project's `garage` volume. Preserve the private configuration and Caddy volumes securely. Check that the backup is readable.
2. Check out the new release in the same directory. Set `CHECKIN_VERSION` in the existing `.env` to the published release number without the leading `v`. Preserve the key, project name and storage path.
3. Run `docker compose -f nas.yaml config --quiet` and `docker compose -f nas.yaml up -d --wait`. Verify the health endpoint, sign-in, vehicle records and an attachment.
4. For rollback after a migration, stop the service and restore the matching backup and configuration with the previous release. Avoid `down -v`, which deletes named volumes.

To validate both templates without starting services, run `node --test scripts/templates.test.mjs` from the repository root with Node.js 24 and Docker Compose installed. The tests supply temporary values and ignore your private configuration.
