import { useEffect, useRef, type ReactNode } from "react";

export type TokenAction = { kind: "issue" } | { kind: "confirm" | "revoke"; id: number };
export type TokenListState<T> = { items: T[] } | { error: string } | null;

interface ActiveTokenItem {
  id: number;
  name: string;
  expiresAt: string;
}

const expiryFormat = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium" });

export function formatTokenDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : expiryFormat.format(date);
}

export function CopyField({
  label,
  value,
  multiline,
  copyLabel,
  onFeedback,
}: {
  label: string;
  value: string;
  multiline?: boolean;
  copyLabel?: string;
  onFeedback: (message: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const field = {
    ref: (element: HTMLInputElement | HTMLTextAreaElement | null) => { inputRef.current = element; },
    value, readOnly: true, autoComplete: "off", spellCheck: false,
  };

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      onFeedback("Скопировано");
    } catch {
      inputRef.current?.focus();
      inputRef.current?.select();
      onFeedback("Скопируйте выделенный текст вручную.");
    }
  }

  return (
    <div className="mcp-copy">
      <label>
        {label}
        {multiline || value.includes("\n") ? <textarea {...field} rows={4} /> : <input {...field} />}
      </label>
      <button type="button" className="odo-save-btn" aria-label={copyLabel ?? `Копировать: ${label}`} onClick={() => void copy()}>
        {copyLabel ?? "Копировать"}
      </button>
    </div>
  );
}

interface ActiveTokensListProps<T extends ActiveTokenItem> {
  list: TokenListState<T>;
  action: TokenAction | null;
  isOnline?: boolean;
  connections?: boolean;
  onRetry: () => void;
  onConfirmStart: (id: number) => void;
  onConfirmCancel: () => void;
  onRevoke: (item: T) => void;
  getConfirmText: (item: T) => string;
  renderBadge?: (item: T) => ReactNode;
}

export function ActiveTokensList<T extends ActiveTokenItem>({
  list,
  action,
  isOnline = true,
  connections = false,
  onRetry,
  onConfirmStart,
  onConfirmCancel,
  onRevoke,
  getConfirmText,
  renderBadge,
}: ActiveTokensListProps<T>) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const revokeOpener = useRef<HTMLButtonElement>(null);
  const items = list && "items" in list ? list.items : null;
  const pending = action?.kind === "issue" || action?.kind === "revoke";

  useEffect(() => {
    if (action?.kind === "confirm") {
      cancelRef.current?.focus();
    }
  }, [action]);

  return (
    <>
      {!list ? <p role="status">{connections ? "Проверяем подключения…" : "Загружаем подключения…"}</p> : null}
      {list && "error" in list ? (
        <div className="sheet-error-box" role="alert">
          <span>{list.error}</span>
          <button type="button" className="sheet-retry-btn" disabled={!isOnline} onClick={onRetry}>
            Повторить
          </button>
        </div>
      ) : null}
      {items?.length === 0 ? <p>{connections ? "Активных подключений пока нет." : "Активных ключей пока нет."}</p> : null}
      {items && items.length > 0 ? (
        <ul className="mcp-tokens">
          {items.map((item) => (
            <li key={item.id}>
              <div className="mcp-token-row">
                <div className="mcp-token-meta">
                  <strong>{item.name}</strong>
                  {renderBadge ? renderBadge(item) : null}
                  <p>
                    Действует до <time dateTime={item.expiresAt}>{formatTokenDate(item.expiresAt)}</time>
                  </p>
                </div>
                <button
                  type="button"
                  className="inline-danger-btn"
                  disabled={pending || !isOnline}
                  aria-label={connections ? `Отключить «${item.name}»` : `Отозвать токен «${item.name}»`}
                  onClick={(event) => {
                    revokeOpener.current = event.currentTarget;
                    onConfirmStart(item.id);
                  }}
                >
                  {connections ? "Отключить" : "Отозвать"}
                </button>
              </div>
              {action && "id" in action && action.id === item.id ? (
                <div className="mcp-confirm">
                  <p>{getConfirmText(item)}</p>
                  <button
                    ref={cancelRef}
                    type="button"
                    className="odo-save-btn"
                    disabled={pending}
                    onClick={() => {
                      onConfirmCancel();
                      revokeOpener.current?.focus();
                    }}
                  >
                    Отмена
                  </button>
                  <button
                    type="button"
                    className="inline-danger-btn"
                    disabled={pending || !isOnline}
                    onClick={() => onRevoke(item)}
                  >
                    {connections ? (pending ? "Отключаем…" : "Подтвердить отключение") : (pending ? "Отзываем…" : "Подтвердить отзыв")}
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
