# Try Check-in locally

Use Docker Compose v2.24 or newer with a local Docker Engine 28 or newer. Earlier engines can expose localhost ports to other machines on the same network. From the repository root, start the standalone demo.

```sh
docker compose -f deploy/compose.demo.yaml up --build --wait
```

Open [http://127.0.0.1:18080](http://127.0.0.1:18080) in a private browser window and click **Локальный вход (dev)**. No Telegram account, HTTPS certificate or API key is needed. The first build downloads dependencies.

The sample BMW 530i starts at 84,312 km. Open **Расходы** to explore fuel, parking, wash and service entries. The dates are relative to startup, so some records may fall in the previous month. Add an expense and see how the totals change.

## Reset

```sh
docker compose -f deploy/compose.demo.yaml down
```

Close the private window to clear its session and local drafts. Run the startup command again for a fresh garage. The database and uploads live on a temporary filesystem and disappear when the container stops.

## Isolation

The demo publishes only on IPv4 loopback. It uses the development sign-in, so anyone able to reach that port can modify the same sample garage. Use fictional data only. Keep the port off public proxies and tunnels. A private window separates local cookies from other Check-in installations.

The standalone configuration mounts no production database, uploads or environment file. Always pass only `-f deploy/compose.demo.yaml` for the demo. For real records, use the [normal deployment](../README.en.md#run-from-source) with Telegram authentication.
