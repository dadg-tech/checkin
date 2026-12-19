import { useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api.ts";
import { t } from "../lib/i18n.ts";

export function LocalLogin() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const input = event.currentTarget.querySelector("input")!;
      await api.localLogin(input.value.trim());
      window.location.reload();
    } catch (err) {
      setPending(false);
      setError(err instanceof ApiError && err.status === 401
        ? t("Неверный ключ входа.", "Incorrect sign-in key.")
        : t("Не удалось войти. Повторите попытку.", "Sign-in failed. Try again."));
    }
  }

  if (!window.isSecureContext) {
    return <p role="alert">{t("Откройте гараж через HTTPS или localhost.", "Open the garage over HTTPS or localhost.")}</p>;
  }

  return (
    <form className="auth-actions" onSubmit={login}>
      <label htmlFor="local-key">{t("Ключ входа", "Sign-in key")}</label>
      <input id="local-key" type="password" autoComplete="current-password" required disabled={pending} />
      {error && <div className="auth-error" role="alert">{error}</div>}
      <button type="submit" className="auth-primary-btn" disabled={pending} aria-busy={pending}>
        {pending ? t("Входим…", "Signing in…") : t("Войти", "Sign in")}
      </button>
    </form>
  );
}
