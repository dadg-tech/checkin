# Connecting Check-in via MCP

In Profile, open **Помощники в чате** and pick an assistant. Start with «Открыть в ChatGPT»; the URL for other apps is under «Настроить вручную». Enable **История и расходы** for reports and duplicate checks, **Добавление записей** for logging receipts, and grant expense editing/deletion separately.

- **Grok Bot.** Download the [plugin package](../../web/public/checkin-grok-bot.zip). The archive contains the manifest, `mcp.json`, logo, and skill. Install the unpacked directory using your organization's [plugin setup](https://docs.grok.com/build/agents-window/reference/plugins) and set `CHECKIN_MCP_URL` from Profile. Verify by asking for a garage overview. [Grok Bot](https://docs.grok.com/grok-bot/mcp) loads workflows from the skill; the package contains no keys.
- **OAuth for [ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt), [Grok](https://docs.grok.com/grok/connectors), and Grok Bot.** Add the server URL from Profile in connector settings with automatic client registration. Sign in via Telegram and review the client name and scopes. Read access is the default. Connections can be revoked in **Помощники в чате** (including in read-only mode). If a client requests read-only, use a manual token with write scopes for mutations.
- **GigaChat via [GigaAgent](https://agent.giga.chat/docs/next/user-guide/connectors).** In an agent using GigaChat, open «Коннекторы» → «Управление коннекторами» → «Свой коннектор». Paste the MCP URL from Profile, choose Bearer auth, paste the token, and enable the server in chat.

## Garage access

During OAuth login, select your owned cars (family-shared cars are excluded). Re-authorize after 90 days or revoke earlier in Check-in Profile. ChatGPT and Grok support reading and adding records. The optional ChatGPT Sites integration uses separate permissions.

## Codex

Replace `https://garage.example` with your public Check-in origin. If the server is not yet added, run `codex mcp add checkin --url https://garage.example/api/v1/mcp`. To edit car details and covers, log in with the required scopes:

```sh
codex mcp login checkin --scopes read,edit_car
```

Sign in via Telegram. Only approve «Локальное приложение» after running the command on this machine. Codex defaults to `read`. Append `,write` for expenses and odometer updates, `,passport` to read VIN, plate, and passport fields, or `,manage_cars` to manage the garage and vehicle lifecycle. Writing passport fields requires both `passport` and `edit_passport`.

## First-time setup in chat

Grant `manage_cars` and write: «Настрой мой гараж. У меня BMW 320Li, пробег 23 100 км». The assistant finds the starter card, previews changes, and completes setup after confirmation. The same scope allows adding, archiving, and restoring cars; the connection gains access to cars it creates.

Attach a front three-quarter photo (plus optional wheel/headlight shots) and ask: «Заполни карточку по моим данным и сделай студийную обложку Чек-ина по фото. Покажи изменения и изображение до сохранения».

Codex uses its image generator and the garage's studio reference. Requires a client with image-to-image generation and access to the output file. After chat confirmation, Codex uploads only the final image, replacing any previous custom photo. If image generation or file access is unavailable, never pass the original photo off as a finished studio cover.

Manual tokens expire after 90 days; revoke old tokens in Profile after rotating.

Build the Grok Bot plugin with `python3 integrations/checkin/build.py`. Verify the archive with `cd web && npm run test:e2e -- e2e/mcp.spec.ts --project=desktop-1280`.
