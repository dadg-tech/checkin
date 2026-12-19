import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { CreateMcpTokenResponse, McpScope, McpToken } from "@shared/types";
import { useAppInfo } from "../lib/app-info.ts";
import { api, getErrorMessage } from "../lib/api.ts";
import { getTelegramWebApp, isTelegramMiniApp } from "../lib/telegram.ts";
import { ChevronRightIcon } from "./Icons.tsx";
import { ActiveTokensList, CopyField, formatTokenDate, type TokenAction, type TokenListState } from "./TokenControls.tsx";

const scopeOptions: { scope: McpScope; label: string; detail: string }[] = [
  { scope: "write", label: "Добавление записей", detail: "Видеть список машин и записывать расходы, работы, пробег, проблемы и сезонные переобувки." },
  { scope: "read", label: "История и расходы", detail: "Смотреть машины, траты, работы, ТО, проблемы, дневник симптомов, место хранения шин, напоминания, гарантии и аналитику." },
  { scope: "edit_expenses", label: "Изменение и удаление расходов", detail: "Исправлять и удалять расходы. В семейном гараже редактор может менять только свои записи." },
  { scope: "edit_car", label: "Карточка и обложка автомобиля", detail: "Менять название, версию, госномер, VIN, поля паспорта и обложку своих машин." },
  { scope: "import_expenses", label: "Импорт расходов", detail: "Проверять выписки, добавлять расходы списком и откатывать свои импорты." },
  { scope: "attachments", label: "Файлы и чеки", detail: "Загружать, просматривать, прикреплять, удалять и восстанавливать вложения." },
  { scope: "edit_records", label: "Журнал и пробег", detail: "Исправлять работы и пробег, удалять работы, смотреть историю изменений и восстанавливать записи." },
  { scope: "manage_records", label: "Обслуживание машины", detail: "Менять шины, напоминания, ТО, неисправности, запчасти, гарантии, осмотры и симптомы." },
  { scope: "manage_cars", label: "Машины в гараже", detail: "Настраивать новый гараж, добавлять машины, переносить их в архив и возвращать из архива. Удалять машины нельзя." },
  { scope: "passport", label: "Паспорт и VIN", detail: "Читать VIN, все поля паспорта и полисы." },
  { scope: "edit_passport", label: "Изменение паспорта", detail: "Менять паспорт, сведения о покупке и страховках. Нужно также выбрать «Паспорт и VIN»." },
  { scope: "manage", label: "Управление делами", detail: "Переносить и завершать ТО, закрывать проблемы, создавать напоминания. Сумма и пробег по работе попадут в журнал." },
];

function scopeNames(scopes: McpScope[] = ["write"]) {
  return scopeOptions.filter(({ scope }) => scopes.includes(scope)).map(({ label }) => label).join(" · ");
}

const clients = ["ChatGPT", "Grok Bot", "ГигаЧат"] as const;
type Client = typeof clients[number];

function ClientSetup({ url: serverLink, client, onChange }: { url: string; client: Client; onChange: (name: Client) => void }) {
  const [notice, setNotice] = useState("");
  const garageLink = useAppInfo()?.mcpSitesUrl;
  const chatGPT = client === "ChatGPT";
  const giga = client === "ГигаЧат";
  const prompt = "Помоги подключить мой гараж Чек-ин (DriveIn). Если доступ уже есть, покажи мои машины. Ничего не меняй без моего подтверждения. " +
    (chatGPT && garageLink ? `Если нужно войти, дай ссылку ${garageLink} и объясни, как выбрать DriveIn в ChatGPT.`
      : `Если нужна настройка, помоги подключить ${serverLink} в ${chatGPT ? "ChatGPT" : giga ? "GigaAgent" : "Grok Bot"}. Не проси присылать ключи или пароли в чат.`);
  const href = giga ? "https://giga.chat/" :
    (chatGPT ? "https://chatgpt.com/" : "https://grok.com/") + "?q=" + encodeURIComponent(prompt);

  function openLink(event: React.MouseEvent<HTMLAnchorElement>) {
    const telegram = getTelegramWebApp();
    if (isTelegramMiniApp() && telegram?.openLink) {
      telegram.openLink(event.currentTarget.href);
      event.preventDefault();
    }
  }

  return (
    <div className="mcp-setup">
      <div className="mini-seg" role="group" aria-label="Выберите помощника">
        {clients.map((name) => (
          <button type="button" key={name} aria-pressed={client === name} onClick={() => {
            onChange(name);
            setNotice("");
          }}>{name}</button>
        ))}
      </div>
      <p>{chatGPT
        ? "Спросите, сколько ушло на бензин, добавьте заправку или сделайте обложку по фото машины."
        : "Попросите помощника подключить гараж и показать ваши машины."}</p>
      <a className="automation-download assistant-launch" href={href} target="_blank" rel="noopener noreferrer" onClick={event => {
        if (giga) {
          const copy = navigator.clipboard?.writeText(prompt);
          if (copy) void copy.then(() => setNotice("Текст скопирован. Вставьте его в чат."), () => setNotice("Откройте готовое сообщение ниже и скопируйте его."));
          else setNotice("Откройте готовое сообщение ниже и скопируйте его.");
        }
        openLink(event);
      }}>{giga ? "Скопировать и открыть ГигаЧат" : `Открыть в ${client}`}</a>
      <p>{giga ? "Вставьте готовое сообщение в чат." : "В чат передадим просьбу подключить гараж и показать ваши машины."} Доступ вы подтверждаете сами.</p>
      <details key={client}>
        <summary>Если чат открылся без сообщения</summary>
        <CopyField label="Сообщение для помощника" value={prompt} multiline onFeedback={setNotice} />
      </details>
      {chatGPT && garageLink ? (
        <>
          <a className="assistant-link" href={garageLink} onClick={openLink} target="_blank" rel="noopener noreferrer">Подключить гараж через Telegram</a>
          <p>Если гараж уже подключён, нажмите «Разрешить изменения», чтобы добавлять записи. Можно оставить только просмотр.</p>
        </>
      ) : null}
      <details key={client + "-manual"}>
        <summary>Настроить вручную</summary>
        <p>{chatGPT ? "Если DriveIn нет в списке, в веб-версии ChatGPT добавьте приложение с адресом ниже. Выберите OAuth и автоматическую регистрацию."
          : giga ? "В GigaAgent откройте «Коннекторы» → «Свой коннектор». Вставьте адрес ниже, выберите Bearer и добавьте ключ в поле авторизации."
          : "В настройках Grok Bot укажите адрес ниже в поле CHECKIN_MCP_URL и войдите через Telegram."}</p>
        <CopyField label="Адрес гаража" value={serverLink} onFeedback={setNotice} />
        {client === "Grok Bot" && (
          <a className="automation-download" href="/checkin-grok-bot.zip" download onClick={openLink}>
            Скачать плагин Grok Bot (.zip)
          </a>
        )}
      </details>
      {notice ? <p role="status">{notice}</p> : null}
    </div>
  );
}

function TokenDetails({ item }: { item: McpToken }) {
  const remaining = Date.parse(item.expiresAt) - Date.now();
  return (
    <>
      <p>{scopeNames(item.scopes)}</p>
      <p>{item.lastUsedAt
        ? <>Последнее использование <time dateTime={item.lastUsedAt}>{formatTokenDate(item.lastUsedAt)}</time></>
        : "Нет данных об использовании"}</p>
      {remaining > 0 && remaining <= 7 * 86_400_000 && <p className="mcp-expiring">Срок истекает в течение недели. Подключите помощника заново.</p>}
    </>
  );
}

export function McpAccessSection({ readOnly }: { readOnly: boolean }) {
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="form-group" aria-label="Помощники">
      <button
        type="button"
        className="disclosure-btn mcp-toggle"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded(!expanded)}
      >
        Помощники в чате
        <span className="chevron" aria-hidden="true"><ChevronRightIcon /></span>
      </button>
      <div id={panelId} hidden={!expanded}>
        {expanded ? <McpTokenPanel readOnly={readOnly} /> : null}
      </div>
    </section>
  );
}

function McpTokenPanel({ readOnly }: { readOnly: boolean }) {
  const nameId = useId();
  const [client, setClient] = useState<Client>("ChatGPT");
  const oauth = client !== "ГигаЧат";
  const [list, setList] = useState<TokenListState<McpToken>>(null);
  const [attempt, setAttempt] = useState(0);
  const [issued, setIssued] = useState<CreateMcpTokenResponse | null>(null);
  const [chosenScopes, setScopes] = useState<McpScope[] | null>(null);
  const scopes: McpScope[] = chosenScopes ?? ["read"];
  const [action, setAction] = useState<TokenAction | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const issuedRef = useRef<HTMLDivElement>(null);
  const url = new URL("/api/v1/mcp", window.location.origin).href;
  const items = list && "items" in list ? list.items : null;
  const chatGPT = items?.find(item => item.oauthClientId === "checkin-chatgpt-sites") ?? items?.find(item => item.oauthClientId === "checkin-chatgpt");
  const pending = action?.kind === "issue" || action?.kind === "revoke";

  useEffect(() => {
    const controller = new AbortController();
    void api.getMcpTokens(controller.signal).then(
      (response) => {
        if (!controller.signal.aborted) setList({ items: response.items.map(item =>
          item.oauthClientId === "checkin-chatgpt-sites" ? { ...item, name: "DriveIn в ChatGPT" } : item,
        ) });
      },
      (err) => {
        if (!controller.signal.aborted) setList({ error: getErrorMessage(err) });
      },
    );
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (issued) issuedRef.current?.scrollIntoView({ block: "nearest" });
  }, [issued]);

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || oauth || !items || action || !scopes.length) return;
    const name = nameRef.current!.value.trim();
    if (!name) {
      setError("Введите название подключения.");
      nameRef.current?.focus();
      return;
    }
    setError("");
    setNotice("");
    setAction({ kind: "issue" });
    try {
      const created = await api.createMcpToken({ name, scopes });
      setIssued(created);
      setList({ items: [created.item, ...items] });
      setScopes(null);
      if (nameRef.current) nameRef.current.value = "";
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setAction(null);
    }
  }

  async function revoke(item: McpToken) {
    if (!items || action?.kind !== "confirm" || action.id !== item.id) return;
    setError("");
    setNotice("");
    setAction({ kind: "revoke", id: item.id });
    try {
      await api.deleteMcpToken(item.id);
      if (issued?.item.id === item.id) setIssued(null);
      setList({ items: items.filter(({ id }) => id !== item.id) });
      setAction(null);
      setNotice(`Доступ для «${item.name}» отключён`);
      (nameRef.current ?? headingRef.current)?.focus();
    } catch (err) {
      setError(getErrorMessage(err));
      setAction({ kind: "confirm", id: item.id });
    }
  }

  return (
    <div className="mcp-panel">
      <ClientSetup url={url} client={client} onChange={next => {
        if (client !== next) {
          setClient(next);
          setScopes(null);
        }
      }} />

      {client === "ChatGPT" && items && (
        <div className="mcp-setup">
          <p role="status">{chatGPT
            ? chatGPT.lastUsedAt ? `Последний запрос · ${formatTokenDate(chatGPT.lastUsedAt)}` : "Доступ выдан. Запросов пока нет."
            : "Подключений ChatGPT пока нет."}</p>
          <button type="button" className="sheet-nav-btn" disabled={!!action} onClick={() => {
            setList(null);
            setAttempt(n => n + 1);
          }}>Обновить статус</button>
        </div>
      )}
      {readOnly ? <p>В режиме просмотра можно пользоваться действующими подключениями и отключать их.</p> : !oauth && <form onSubmit={(event) => void issue(event)} className="mcp-form">
        <label htmlFor={nameId}>Название подключения</label>
        <input ref={nameRef} id={nameId} name="name" type="text" required autoComplete="off" placeholder={client} disabled={action?.kind === "issue"} />
        <fieldset className="mcp-scopes" disabled={pending}>
          <legend>Что разрешить</legend>
          <p>Выбранные права действуют 90 дней для всех машин в вашем гараже.</p>
          {scopeOptions.map(({ scope, label, detail }) => (
            <label key={scope}>
              <input type="checkbox" checked={scopes.includes(scope)} onChange={(event) => {
                const updated = new Set(scopes);
                if (event.target.checked) {
                  updated.add(scope);
                  if (scope === "edit_passport") updated.add("passport");
                } else {
                  updated.delete(scope);
                  if (scope === "passport") updated.delete("edit_passport");
                }
                setScopes([...updated]);
              }} />
              <span><strong>{label}</strong><small>{detail}</small></span>
            </label>
          ))}
          {!scopes.length ? <p role="status">Выберите хотя бы одно право.</p> : null}
        </fieldset>
        <button type="submit" className="odo-save-btn" disabled={!items || action !== null || !scopes.length}>
          {action?.kind === "issue" ? "Создаём…" : "Создать ключ"}
        </button>
      </form>}

      {issued && !oauth ? (
        <div ref={issuedRef} className="mcp-issued">
          <strong>{issued.item.name}</strong>
          <p>{scopeNames(issued.item.scopes)}</p>
          <p role="status">Скопируйте ключ сейчас. Он понадобится в настройках ГигаЧата. Не отправляйте его в чат.</p>
          <CopyField label="Ключ для ГигаЧата" value={issued.token} onFeedback={setNotice} />
        </div>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <div role="alert" className="sheet-error-box">{error}</div> : null}

      <h3 ref={headingRef} tabIndex={-1}>Ваши подключения</h3>
      <ActiveTokensList
        connections
        list={list}
        action={action}
        onRetry={() => {
          setList(null);
          setAttempt((n) => n + 1);
        }}
        onConfirmStart={(id) => {
          setError("");
          setAction({ kind: "confirm", id });
        }}
        onConfirmCancel={() => {
          setAction(null);
          setError("");
        }}
        onRevoke={(item) => void revoke(item)}
        getConfirmText={(item) => `Отключить «${item.name}»? Помощник потеряет доступ к гаражу.`}
        renderBadge={(item) => <TokenDetails item={item} />}
      />
    </div>
  );
}
