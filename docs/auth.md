# Single-user sign-in without Telegram

Choose this mode for one person using a private Check-in instance. Everyone with the key can read and change the same garage. Use Telegram authentication for separate accounts. Local sign-in grants regular garage access without admin privileges. It does not connect existing Telegram garages, enable Telegram notifications or claim legacy data.

## Set up a garage

1. Generate a new key with `openssl rand -hex 32`. Keep it in a password manager.
2. In the repository root, put `LOCAL_LOGIN_KEY=` followed by the 64 generated characters in your private `.env`. Protect that file with `chmod 600 .env`. Keep `COOKIE_SECURE=1` and `DEV_ALLOW_BYPASS=0`. Leave Telegram owner, whitelist, bot credentials, club channels and OIDC client and redirect settings empty.
3. Run `docker compose up -d --wait` with the v0.2.0 or later image. Open `http://localhost:8080/` on the Docker host, or use HTTPS through your reverse proxy on another device. Keep the backend port private.
4. Enter the key in **Sign-in key** (**Ключ входа**). Never send the key in a URL. Check-in creates a garage on first login and remembers the session in a secure HTTP-only cookie.

Use a fresh data volume and a dedicated browser origin for this instance. The first sign-in creates a single account with a reserved numeric identifier outside the Telegram user range. This number may appear in profile and export fields labeled Telegram ID. It does not represent a messaging account.

## Replace a key

Generate a new key, replace the old value in `.env` and recreate the service by repeating your original install command (`./scripts/install.sh` for the pinned image or `./scripts/install.sh --source` for a local build). Sign in with the new key to access the same garage. Clearing the setting disables local login. Previous sessions are rejected on their next server request. Never reuse an old key.

Changing a key does not remove offline data from other devices or revoke separately issued API credentials and shared links. Sign out on shared devices, clear site data and revoke any exposed integrations or links separately. The login key does not encrypt the database or backups.

## DADG ID sign-in

DADG ID is an optional third sign-in mode alongside the personal key and Telegram. Configure all three values together: `DADG_ID_ISSUER`, `DADG_ID_CLIENT_ID` and `DADG_ID_REDIRECT_URL`. Optional settings control passkey requirements and link signing: `DADG_ID_REQUIRE_PASSKEY=1`, `DADG_ID_PRIVATE_KEY` or `DADG_ID_PRIVATE_KEY_FILE`. It can run alone or together with Telegram; combining it with `LOCAL_LOGIN_KEY` is rejected by the installer.

The redirect URL must point to `/api/v1/auth/dadg/callback` on the public HTTPS origin. When the app is mounted under a subpath, set `APP_ENTRY_PATH` to the default landing path (default `/`). Partial DADG ID configuration stops the installer before services start. See the [self-host guide](self-host.md) and the [API contract](../shared/api-contract.md) for the callback routes.
