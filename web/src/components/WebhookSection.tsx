import { useQuery } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import type { CarOption, Webhook, WebhookEvent } from "@shared/types";
import { ApiError, getErrorMessage, webhooksApi } from "../lib/api.ts";
import { displayCarName } from "../lib/car-name.ts";
import { locale, t } from "../lib/i18n.ts";
import { Icon } from "../ui/Icon.tsx";
import { CopyField } from "./TokenControls.tsx";
import { useProfileDraft } from "./ProfileDrafts.ts";
import "./WebhookSection.css";

const events = [
  ["expense.created", t("Webhooks.created")],
  ["expense.updated", t("Webhooks.updated")],
  ["expense.deleted", t("Webhooks.deleted")],
  ["service.completed", t("Webhooks.completed")],
  ["odometer.updated", t("Webhooks.odometer")],
] as const satisfies readonly [WebhookEvent, string][];

const statuses = {
  pending: t("Webhooks.pending"),
  delivered: t("Webhooks.delivered"),
  failed: t("Webhooks.failed"),
};

function message(error: unknown) {
  return error instanceof ApiError && error.code === "webhooks_unavailable"
    ? t("Webhooks.unavailable") : getErrorMessage(error);
}

interface Props {
  userId: number;
  cars: CarOption[];
  isOnline: boolean;
  readOnly: boolean;
  initiallyOpen?: boolean;
}

export default function WebhookSection(props: Props) {
  const panel = useId();
  const [open, setOpen] = useState(props.initiallyOpen ?? false);
  // Collapsing must not discard a signing secret that is shown only once.
  const [opened, setOpened] = useState(props.initiallyOpen ?? false);
  return (
    <section className="form-group" aria-label={t("Webhooks.title")}>
      {props.initiallyOpen ? <h3 className="integration-heading">{t("Webhooks.title")}</h3> : <button type="button" className="disclosure-btn mcp-toggle" aria-expanded={open}
        aria-controls={panel} onClick={() => { setOpen(!open); setOpened(true); }}>
        {t("Webhooks.title")}
        <span className="chevron" aria-hidden="true"><Icon name="next" size={12} weight="bold" /></span>
      </button>}
      <div id={panel} hidden={!open}>
        {opened && <WebhookPanel {...props} />}
      </div>
    </section>
  );
}

function WebhookPanel({ userId, cars, isOnline, readOnly }: Props) {
  const [secret, setSecret] = useState("");
  const [dirty, setDirty] = useState(false);
  useProfileDraft(dirty);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<number>();
  const [history, setHistory] = useState<number>();
  const list = useQuery({
    queryKey: ["webhooks", userId],
    queryFn: ({ signal }) => webhooksApi.listWebhooks(signal),
    enabled: isOnline, retry: false, gcTime: 0,
  });

  async function save(action: () => Promise<unknown>) {
    if (busy || !isOnline) return;
    setBusy(true);
    setError("");
    try {
      await action();
      setConfirm(undefined);
      await list.refetch();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const carId = Number(form.get("carId"));
    const selected = events.filter(([id]) => form.has(id)).map(([id]) => id);
    if (!selected.length) {
      setError(t("Webhooks.selectEvent"));
      return;
    }
    void save(async () => {
      const result = await webhooksApi.createWebhook({
        url: String(form.get("url")).trim(), events: selected, ...(carId ? { carId } : {}),
      });
      setDirty(false);
      setSecret(result.secret);
    });
  }

  function carLabel(item: Webhook) {
    if (!item.carId) return t("Webhooks.allCars");
    const car = cars.find(option => option.id === item.carId);
    return car ? displayCarName(car.name) : t("Webhooks.carId", { id: item.carId });
  }

  const locked = busy || !isOnline;
  return (
    <div className="mcp-panel automation-panel webhook-panel">
      <p>{t("Webhooks.description")}</p>
      {!isOnline && <p role="status">{t("AutomationAccessSection.youReOfflineConnectToTheInternetTo")}</p>}
      {secret ? (
        <div className="mcp-issued">
          <p role="status">{t("Webhooks.once")}</p>
          <CopyField label={t("Webhooks.secret")} value={secret} onFeedback={setFeedback} />
          {feedback && <p role="status">{feedback}</p>}
          <button type="button" className="btn-ghost" onClick={() => { setSecret(""); setFeedback(""); }}>
            {t("Webhooks.saved")}
          </button>
        </div>
      ) : !readOnly && list.data && (
        <form className="mcp-form" onSubmit={create} onChange={event => {
          const fields = new FormData(event.currentTarget);
          setDirty(Boolean(fields.get("url") || fields.get("carId") || events.some(([id]) => fields.has(id))));
        }}>
          <label>{t("Webhooks.url")}
            <input name="url" type="url" required maxLength={2048} pattern="https://.+" placeholder="https://example.org/checkin"
              autoComplete="off" spellCheck={false} disabled={locked} />
          </label>
          <label>{t("Webhooks.car")}
            <select name="carId" disabled={locked}>
              <option value="">{t("Webhooks.allCars")}</option>
              {cars.filter(car => car.accessRole === "owner" && !car.archivedAt).map(car => (
                <option key={car.id} value={car.id}>{displayCarName(car.name)}</option>
              ))}
            </select>
          </label>
          <fieldset className="mcp-scopes" disabled={locked}>
            <legend>{t("Webhooks.events")}</legend>
            {events.map(([id, label]) => (
              <label key={id}><input type="checkbox" name={id} /><span>{label}<small>{id}</small></span></label>
            ))}
          </fieldset>
          <button className="odo-save-btn min-h-tap shrink-0" type="submit" disabled={locked}>{t("Webhooks.create")}</button>
        </form>
      )}
      {error && <div className="sheet-error-box" role="alert">{error}</div>}
      {list.isLoading && <p role="status">{t("App.loading")}</p>}
      {list.isError && <div role="alert">{message(list.error)}
        <button type="button" className="btn-ghost" disabled={locked} onClick={() => void list.refetch()}>{t("App.retry")}</button>
      </div>}
      {list.data?.items.length === 0 && <p>{t("Webhooks.empty")}</p>}
      <ul className="mcp-tokens">
        {list.data?.items.map(item => (
          <li key={item.id} className="webhook-item">
            <strong dir="ltr">{item.url}</strong>
            <p>{item.enabled ? t("Webhooks.enabled") : t("Webhooks.disabled")} · {carLabel(item)}</p>
            <p>{item.events.join(", ")}</p>
            <div className="mcp-token-row">
              <button type="button" className="btn-ghost" disabled={locked || (readOnly && !item.enabled)}
                onClick={() => void save(() => webhooksApi.updateWebhook(item.id, { enabled: !item.enabled }))}>
                {item.enabled ? t("Webhooks.disable") : t("Webhooks.enable")}
              </button>
              <button type="button" className="inline-danger-btn" disabled={locked}
                onClick={() => setConfirm(item.id)}>{t("Webhooks.delete")}</button>
            </div>
            {confirm === item.id && <div className="mcp-confirm">
              <p>{t("Webhooks.confirm")}</p>
              <button type="button" className="btn-ghost" disabled={busy} onClick={() => setConfirm(undefined)}>{t("TokenControls.cancel")}</button>
              <button type="button" className="inline-danger-btn" disabled={locked}
                onClick={() => void save(() => webhooksApi.deleteWebhook(item.id))}>{t("Webhooks.confirmDelete")}</button>
            </div>}
            <button type="button" className="btn-ghost" aria-expanded={history === item.id} disabled={!isOnline}
              onClick={() => setHistory(history === item.id ? undefined : item.id)}>{t("Webhooks.history")}</button>
            {history === item.id && isOnline && <Deliveries userId={userId} id={item.id} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Deliveries({ userId, id }: { userId: number; id: number }) {
  const list = useQuery({
    queryKey: ["webhook-deliveries", userId, id],
    queryFn: ({ signal }) => webhooksApi.getWebhookDeliveries(id, signal),
    retry: false, gcTime: 0,
  });
  if (list.isLoading) return <p role="status">{t("App.loading")}</p>;
  if (list.isError) return <p role="alert">{message(list.error)}</p>;
  if (!list.data?.items.length) return <p>{t("Webhooks.noDeliveries")}</p>;
  return <ul className="mcp-tokens">{list.data.items.slice(0, 10).map(item => (
    <li key={item.id} className="webhook-item">
      <strong>{item.eventType}</strong>
      <p>{new Date(item.createdAt).toLocaleString(locale)}</p>
      <p>{statuses[item.status]} {item.lastStatusCode}</p>
      {item.lastError && <p>{item.lastError}</p>}
    </li>
  ))}</ul>;
}
