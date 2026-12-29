# Self-hosted Compose with shared Caddy network

Use this deployment when remote MCP clients must reach the app behind TLS termination on the same host. Caddy publishes ports 80 and 443, while the app and optional speech sidecar share Caddy's network namespace so the app sees loopback requests. This configuration requires Telegram credentials and has its own storage settings; see [docs/self-host.md](../../docs/self-host.md) for the standard installer and proxy options.

```sh
cp deploy/selfhost/.env.example deploy/selfhost/.env
# Edit deploy/selfhost/.env, then from this directory:
docker compose up -d --build
```

- `compose.yaml` runs the pinned Caddy image and the app on the shared loopback network.
- Remote MCP works through the published HTTPS endpoint; Caddy blocks deep health and metrics routes.
- Enable the optional local GigaAM v3 speech sidecar with `docker compose --profile stt up -d`. See [stt/README.md](stt/README.md).
- Single-owner templates without Telegram live in [deploy/templates/README.md](../templates/README.md).

For backups, health checks, and upgrades see [docs/health.md](../../docs/health.md). Keep the pinned Caddy digest in `compose.yaml` unless the security review record is updated.
