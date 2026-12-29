import { useEffect, useId, useState, type FormEvent } from "react";
import type { NotificationChannelsState, NtfyChannelRequest } from "@shared/types";
import { ApiError, api, getErrorMessage } from "../lib/api.ts";
import { locale, t } from "../lib/i18n.ts";
import {
  detectWebPushSupport,
  guessDeviceLabel,
  subscribeBrowserPush,
  unsubscribeBrowserPush,
  type WebPushSupport,
} from "../lib/web-push.ts";

const SUBSCRIPTION_INCOMPLETE = "subscription_incomplete";
const dayFormat = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });

function formatDay(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : dayFormat.format(date);
}

function channelError(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "subscription_limit":
        return t("NotificationChannelsSection.subscriptionLimit");
      case "verification_rate_limit":
        return t("NotificationChannelsSection.verificationRateLimit");
      case "invalid_verification_code":
        return t("NotificationChannelsSection.invalidVerificationCode");
      case "notification_channel_unavailable":
        return t("NotificationChannelsSection.channelUnavailable");
      case "notification_delivery_failed":
        return t("NotificationChannelsSection.deliveryFailed");
      default:
        break;
    }
  }
  if (error instanceof Error) {
    if (error.name === "NotAllowedError" || error.name === "PermissionDeniedError") {
      return t("NotificationChannelsSection.browserPermissionDenied");
    }
    if (error.message === SUBSCRIPTION_INCOMPLETE) {
      return t("NotificationChannelsSection.subscriptionFailed");
    }
  }
  return getErrorMessage(error);
}

interface Props {
  isOnline: boolean;
  readOnly: boolean;
}

export function NotificationChannelsSection({ isOnline, readOnly }: Props) {
  const headingId = useId();
  const [channels, setChannels] = useState<NotificationChannelsState | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [support, setSupport] = useState<WebPushSupport>(() => detectWebPushSupport());
  const [ntfyServer, setNtfyServer] = useState("");
  const [ntfyTopic, setNtfyTopic] = useState("");
  const [ntfyToken, setNtfyToken] = useState("");
  const [ntfyClearToken, setNtfyClearToken] = useState(false);
  const [emailAddress, setEmailAddress] = useState("");
  const [emailCode, setEmailCode] = useState("");

  useEffect(() => {
    if (!isOnline) return;
    let cancelled = false;
    setLoading(true);
    api.notificationChannels()
      .then((next) => {
        if (cancelled) return;
        setChannels(next);
        setError("");
      })
      .catch((err) => {
        if (cancelled) return;
        setError(channelError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [isOnline]);

  useEffect(() => {
    if (!channels) return;
    setNtfyServer(channels.ntfy.serverUrl);
    setNtfyTopic(channels.ntfy.topic);
    setEmailAddress(channels.email.address);
  }, [channels?.ntfy.serverUrl, channels?.ntfy.topic, channels?.email.address]);

  async function run(key: string, action: () => Promise<void>) {
    if (!isOnline || busy) return;
    setBusy(key);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (err) {
      setError(channelError(err));
    } finally {
      setBusy("");
    }
  }

  const locked = readOnly || !isOnline || busy !== "";

  function patchChannel(key: "telegram" | "webPush" | "ntfy" | "email", value: boolean) {
    if (!isOnline || readOnly || busy || !channels) return;
    void run(`toggle-${key}`, async () => {
      setChannels(await api.updateNotificationChannels({ [key]: value }));
    });
  }

  function connectDevice() {
    if (!isOnline || readOnly || busy || !channels) return;
    const key = channels.webPush.vapidPublicKey;
    if (!key) return;
    void run("subscribe", async () => {
      const subscription = await subscribeBrowserPush(key);
      const json = subscription.toJSON();
      const p256dh = json.keys?.p256dh;
      const auth = json.keys?.auth;
      if (!json.endpoint || !p256dh || !auth) throw new Error(SUBSCRIPTION_INCOMPLETE);
      const updated = await api.saveWebPushSubscription({
        endpoint: json.endpoint,
        keys: { p256dh, auth },
        deviceLabel: guessDeviceLabel(),
      });
      setChannels(updated);
      setSupport(detectWebPushSupport());
      setNotice(t("NotificationChannelsSection.deviceConnected"));
    });
  }

  function removeDevice(id: number) {
    if (!isOnline || readOnly || busy) return;
    void run(`device-${id}`, async () => {
      const updated = await api.deleteWebPushSubscription(id);
      setChannels(updated);
      if (updated.webPush.subscriptions.length === 0) {
        await unsubscribeBrowserPush().catch(() => null);
      }
      setNotice(t("NotificationChannelsSection.deviceRemoved"));
    });
  }

  function sendTest(kind: "webPush" | "ntfy" | "email") {
    if (!isOnline || readOnly || busy) return;
    const test = kind === "webPush" ? api.testWebPush : kind === "ntfy" ? api.testNtfyChannel : api.testEmailChannel;
    void run(`test-${kind}`, async () => {
      await test();
      setNotice(t("NotificationChannelsSection.testSent"));
    });
  }

  function saveNtfy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!channels || !isOnline || readOnly || busy) return;
    const topic = ntfyTopic.trim();
    if (!topic) {
      setError(t("NotificationChannelsSection.topicRequired"));
      return;
    }
    const serverUrl = ntfyServer.trim();
    const token = ntfyToken.trim();
    const payload: NtfyChannelRequest = { topic };
    if (serverUrl) payload.serverUrl = serverUrl;
    if (ntfyClearToken) payload.clearToken = true;
    else if (token) payload.token = token;
    void run("save-ntfy", async () => {
      const updated = await api.saveNtfyChannel(payload);
      setChannels(updated);
      setNtfyToken("");
      setNtfyClearToken(false);
      setNotice(t("NotificationChannelsSection.ntfySaved"));
    });
  }

  function removeNtfy() {
    if (!isOnline || readOnly || busy) return;
    void run("delete-ntfy", async () => {
      setChannels(await api.deleteNtfyChannel());
      setNtfyToken("");
      setNtfyClearToken(false);
      setNotice(t("NotificationChannelsSection.ntfyRemoved"));
    });
  }

  function sendEmailCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!channels || !isOnline || readOnly || busy) return;
    const address = emailAddress.trim();
    if (!address) {
      setError(t("NotificationChannelsSection.emailRequired"));
      return;
    }
    void run("email-code", async () => {
      const updated = await api.requestEmailVerification({ address });
      setChannels(updated);
      setEmailCode("");
      setNotice(t("NotificationChannelsSection.emailCodeSent"));
    });
  }

  function confirmEmailCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!channels || !isOnline || readOnly || busy) return;
    const code = emailCode.trim();
    if (!/^[0-9]{6}$/.test(code)) {
      setError(t("NotificationChannelsSection.emailCodeInvalid"));
      return;
    }
    void run("email-confirm", async () => {
      const updated = await api.confirmEmailVerification({ code });
      setChannels(updated);
      setEmailCode("");
      setNotice(t("NotificationChannelsSection.emailConfirmed"));
    });
  }

  function removeEmail() {
    if (!isOnline || readOnly || busy) return;
    void run("delete-email", async () => {
      setChannels(await api.deleteEmailChannel());
      setEmailCode("");
      setNotice(t("NotificationChannelsSection.emailRemoved"));
    });
  }

  const webPushGap = support.needsIosInstall;
  const switchDisabled = readOnly || !isOnline || busy !== "";

  return (
    <section className="profile-notifications" aria-labelledby={headingId}>
      <h3 className="form-group-label" id={headingId}>{t("NotificationChannelsSection.title")}</h3>
      {!isOnline && <p className="sheet-section-note" role="status">{t("NotificationChannelsSection.offline")}</p>}
      {readOnly && <p className="sheet-section-note">{t("NotificationChannelsSection.readOnly")}</p>}
      {!channels && loading && <p className="sheet-section-note" role="status">{t("App.loading")}</p>}
      {notice && <p className="sheet-section-note" role="status">{notice}</p>}
      {error && <div className="sheet-error-box" role="alert">{error}</div>}
      {channels && (
        <>
          <div className="form-group">
            <div className="mcp-panel automation-panel">
              <p><strong>Telegram</strong></p>
              {channels.telegram.available ? (
                <button
                  type="button"
                  className="form-cell profile-switch"
                  role="switch"
                  aria-checked={channels.telegram.enabled}
                  aria-disabled={switchDisabled}
                  onClick={() => patchChannel("telegram", !channels.telegram.enabled)}
                >
                  {t("NotificationChannelsSection.telegramToggle")}
                  <span aria-hidden="true" />
                </button>
              ) : (
                <p className="sheet-section-note">{t("NotificationChannelsSection.telegramUnavailable")}</p>
              )}
            </div>
          </div>

          <div className="form-group">
            <div className="mcp-panel automation-panel">
              <p><strong>{t("NotificationChannelsSection.webPushTitle")}</strong></p>
              {!channels.webPush.available ? (
                <p className="sheet-section-note">{t("NotificationChannelsSection.webPushUnavailable")}</p>
              ) : (
                <>
                  {!support.supported && (
                    <p className="sheet-section-note">{t("NotificationChannelsSection.webPushUnsupported")}</p>
                  )}
                  {support.needsIosInstall && (
                    <p className="sheet-section-note">{t("NotificationChannelsSection.iosInstallHint")}</p>
                  )}
                  {channels.webPush.subscriptions.length > 0 && (
                    <button
                      type="button"
                      className="form-cell profile-switch"
                      role="switch"
                      aria-checked={channels.webPush.enabled}
                      aria-disabled={switchDisabled}
                      onClick={() => patchChannel("webPush", !channels.webPush.enabled)}
                    >
                      {t("NotificationChannelsSection.webPushToggle")}
                      <span aria-hidden="true" />
                    </button>
                  )}
                  <div className="mcp-token-row">
                    {!webPushGap && support.supported && (
                      <button
                        type="button"
                        className="odo-save-btn"
                        disabled={readOnly || !isOnline || busy !== ""}
                        onClick={connectDevice}
                      >
                        {busy === "subscribe"
                          ? t("NotificationChannelsSection.connecting")
                          : t("NotificationChannelsSection.connectDevice")}
                      </button>
                    )}
                    {channels.webPush.subscriptions.length > 0 && (
                      <button
                        type="button"
                        className="btn-ghost"
                        disabled={readOnly || !isOnline || busy !== ""}
                        onClick={() => sendTest("webPush")}
                      >
                        {busy === "test-webPush" ? t("NotificationChannelsSection.sending") : t("NotificationChannelsSection.sendTest")}
                      </button>
                    )}
                  </div>
                  {channels.webPush.subscriptions.length === 0 ? (
                    <p className="sheet-section-note">{t("NotificationChannelsSection.noDevices")}</p>
                  ) : (
                    <>
                      <p className="sheet-section-note">{t("NotificationChannelsSection.connectedDevices")}</p>
                      <ul className="mcp-tokens">
                        {channels.webPush.subscriptions.map((device) => (
                          <li key={device.id} className="mcp-token-row">
                            <div>
                              <strong dir="auto">{device.deviceLabel || t("NotificationChannelsSection.unnamedDevice")}</strong>
                              <p className="sheet-section-note">
                                {t("NotificationChannelsSection.connectedOn", { date: formatDay(device.createdAt) })}
                                {" · "}
                                {device.lastSuccessAt
                                  ? t("NotificationChannelsSection.lastDelivery", { date: formatDay(device.lastSuccessAt) })
                                  : t("NotificationChannelsSection.noDeliveryYet")}
                              </p>
                            </div>
                            <button
                              type="button"
                              className="inline-danger-btn"
                              disabled={readOnly || !isOnline || busy !== ""}
                              onClick={() => removeDevice(device.id)}
                            >
                              {t("NotificationChannelsSection.removeDevice")}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="form-group">
            <div className="mcp-panel automation-panel">
              <p><strong>ntfy</strong></p>
              <p className="sheet-section-note">{t("NotificationChannelsSection.ntfyDescription")}</p>
              {channels.ntfy.topic && (
                <button
                  type="button"
                  className="form-cell profile-switch"
                  role="switch"
                  aria-checked={channels.ntfy.enabled}
                  aria-disabled={switchDisabled}
                  onClick={() => patchChannel("ntfy", !channels.ntfy.enabled)}
                >
                  {t("NotificationChannelsSection.ntfyToggle")}
                  <span aria-hidden="true" />
                </button>
              )}
              <form className="mcp-form" onSubmit={saveNtfy}>
                <label>{t("NotificationChannelsSection.ntfyServer")}
                  <input
                    type="url"
                    value={ntfyServer}
                    placeholder="https://ntfy.sh"
                    maxLength={256}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={locked}
                    onChange={(event) => setNtfyServer(event.currentTarget.value)}
                  />
                </label>
                <label>{t("NotificationChannelsSection.ntfyTopic")}
                  <input
                    type="text"
                    value={ntfyTopic}
                    required
                    maxLength={64}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={locked}
                    onChange={(event) => setNtfyTopic(event.currentTarget.value)}
                  />
                </label>
                <label>{t("NotificationChannelsSection.ntfyToken")}
                  <input
                    type="password"
                    value={ntfyToken}
                    maxLength={256}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={locked || ntfyClearToken}
                    onChange={(event) => setNtfyToken(event.currentTarget.value)}
                  />
                </label>
                {channels.ntfy.hasToken && (
                  <>
                    <p className="sheet-section-note">{t("NotificationChannelsSection.ntfyTokenSaved")}</p>
                    <label>
                      <span>
                        <input
                          type="checkbox"
                          checked={ntfyClearToken}
                          disabled={locked}
                          onChange={(event) => setNtfyClearToken(event.currentTarget.checked)}
                        />{" "}
                        {t("NotificationChannelsSection.ntfyClearToken")}
                      </span>
                    </label>
                  </>
                )}
                <div className="mcp-token-row">
                  <button type="submit" className="odo-save-btn" disabled={locked}>
                    {busy === "save-ntfy" ? t("NotificationChannelsSection.saving") : t("NotificationChannelsSection.save")}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={readOnly || !isOnline || busy !== "" || !channels.ntfy.topic}
                    onClick={() => sendTest("ntfy")}
                  >
                    {busy === "test-ntfy" ? t("NotificationChannelsSection.sending") : t("NotificationChannelsSection.sendTest")}
                  </button>
                  <button
                    type="button"
                    className="inline-danger-btn"
                    disabled={readOnly || !isOnline || busy !== "" || (!channels.ntfy.topic && !channels.ntfy.hasToken)}
                    onClick={removeNtfy}
                  >
                    {t("NotificationChannelsSection.remove")}
                  </button>
                </div>
              </form>
            </div>
          </div>

          <div className="form-group">
            <div className="mcp-panel automation-panel">
              <p><strong>{t("NotificationChannelsSection.emailTitle")}</strong></p>
              {!channels.email.available ? (
                <p className="sheet-section-note">{t("NotificationChannelsSection.emailUnavailable")}</p>
              ) : channels.email.verified && channels.email.address ? (
                <>
                  <p><strong dir="auto">{channels.email.address}</strong></p>
                  <button
                    type="button"
                    className="form-cell profile-switch"
                    role="switch"
                    aria-checked={channels.email.enabled}
                    aria-disabled={switchDisabled}
                    onClick={() => patchChannel("email", !channels.email.enabled)}
                  >
                    {t("NotificationChannelsSection.emailToggle")}
                    <span aria-hidden="true" />
                  </button>
                  <div className="mcp-token-row">
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={readOnly || !isOnline || busy !== ""}
                      onClick={() => sendTest("email")}
                    >
                      {busy === "test-email" ? t("NotificationChannelsSection.sending") : t("NotificationChannelsSection.sendTest")}
                    </button>
                    <button
                      type="button"
                      className="inline-danger-btn"
                      disabled={readOnly || !isOnline || busy !== ""}
                      onClick={removeEmail}
                    >
                      {t("NotificationChannelsSection.removeEmail")}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <form className="mcp-form" onSubmit={sendEmailCode}>
                    <label>{t("NotificationChannelsSection.emailAddress")}
                      <input
                        type="email"
                        value={emailAddress}
                        required
                        maxLength={254}
                        autoComplete="email"
                        disabled={locked}
                        onChange={(event) => setEmailAddress(event.currentTarget.value)}
                      />
                    </label>
                    <button type="submit" className="odo-save-btn" disabled={locked}>
                      {busy === "email-code"
                        ? t("NotificationChannelsSection.sendingCode")
                        : t("NotificationChannelsSection.sendCode")}
                    </button>
                  </form>
                  {channels.email.pendingVerification && (
                    <>
                      <p className="sheet-section-note">
                        {t("NotificationChannelsSection.emailPendingNote", { address: channels.email.address })}
                      </p>
                      <form className="mcp-form" onSubmit={confirmEmailCode}>
                        <label>{t("NotificationChannelsSection.emailCode")}
                          <input
                            type="text"
                            value={emailCode}
                            inputMode="numeric"
                            pattern="[0-9]{6}"
                            maxLength={6}
                            autoComplete="one-time-code"
                            placeholder="000000"
                            disabled={locked}
                            onChange={(event) => setEmailCode(event.currentTarget.value.replace(/\D/g, "").slice(0, 6))}
                          />
                        </label>
                        <button type="submit" className="odo-save-btn" disabled={locked}>
                          {busy === "email-confirm"
                            ? t("NotificationChannelsSection.confirming")
                            : t("NotificationChannelsSection.confirm")}
                        </button>
                      </form>
                    </>
                  )}
                  {channels.email.address && (
                    <button
                      type="button"
                      className="inline-danger-btn"
                      disabled={readOnly || !isOnline || busy !== ""}
                      onClick={removeEmail}
                    >
                      {t("NotificationChannelsSection.removeEmail")}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
