import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api.ts";
import { t } from "../lib/i18n.ts";

export function LocalLogin({ returnAction }: { returnAction?: "calendar" }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"invalid" | "failed">();
  const key = useRef<HTMLInputElement>(null);
  const invalid = error === "invalid";
  useEffect(() => {
    if (invalid) key.current?.focus();
  }, [invalid]);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !key.current) return;
    setPending(true);
    setError(undefined);
    try {
      await api.localLogin(key.current.value.trim());
      if (returnAction) window.location.assign("?action=" + returnAction);
      else window.location.reload();
    } catch (err) {
      setPending(false);
      setError(err instanceof ApiError && err.status === 401 ? "invalid" : "failed");
    }
  }

  if (!window.isSecureContext) {
    return <p role="alert">{t("LocalLogin.openTheGarageOverHTTPSOrLocalhost")}</p>;
  }

  return (
    <form className="auth-actions flex flex-col gap-3" onSubmit={login}>
      <label htmlFor="local-key">{t("LocalLogin.signInKey")}</label>
      <input ref={key} id="local-key" type="password" autoComplete="current-password" required disabled={pending}
        aria-invalid={invalid || undefined} aria-describedby={invalid ? "local-error" : undefined} onChange={() => setError(undefined)} />
      {error && <div id="local-error" className="auth-error" role="alert">
        {invalid ? t("LocalLogin.incorrectSignInKey") : t("LocalLogin.signInFailedTryAgain")}
      </div>}
      <button type="submit" className="auth-primary-btn" disabled={pending} aria-busy={pending}>
        {pending ? t("LocalLogin.signingIn") : t("LocalLogin.signIn")}
      </button>
    </form>
  );
}
