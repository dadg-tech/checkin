import { DisclosureList, Disclosure } from "../ui/Accordion.tsx";
import { Checkbox } from "../ui/Checkbox.tsx";
import { ProfileSwitch } from "../ui/Switch.tsx";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { NtfyChannelRequest } from "@shared/types";
import { api } from "../lib/api.ts";
import { locale, t } from "../lib/i18n.ts";
import { channelError, connectPushDevice, deliveryStatus, useNotificationChannels, usePushDevice } from "../lib/notification-channels.ts";
import { isIosDevice, unsubscribeBrowserPush } from "../lib/web-push.ts";
import { useProfileDraft } from "./ProfileDrafts.ts";
import "./NotificationChannelsSection.css";

const dayFormat = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });

function formatDay(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : dayFormat.format(date);
}

type Channel = "telegram" | "webPush" | "ntfy" | "email";

interface Props {
  userId: number;
  isOnline: boolean;
  readOnly: boolean;
  topicCount?: number;
}

export function NotificationChannelsSection({ userId, isOnline, readOnly, topicCount }: Props) {
  const headingId = useId();
  const otherMethodsId = useId();
  const [otherMethodsOpen, setOtherMethodsOpen] = useState(false);
  const { channels, setChannels, loading, loadError, reload } = useNotificationChannels(userId, isOnline);
  const { support, currentDevice, canConnect, refresh } = usePushDevice(userId, isOnline, channels?.webPush);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [feedbackFor, setFeedbackFor] = useState<Channel>();
  const feedbackRef = useRef<HTMLDivElement>(null);
  const topicRef = useRef<HTMLInputElement>(null);
  const [topicMissing, setTopicMissing] = useState(false);
  const topicErrorId = useId();
  const [serverDraft, setNtfyServer] = useState<string>();
  const [topicDraft, setNtfyTopic] = useState<string>();
  const [ntfyToken, setNtfyToken] = useState("");
  const [ntfyClearToken, setNtfyClearToken] = useState(false);
  const [addressDraft, setEmailAddress] = useState<string>();
  const [emailCode, setEmailCode] = useState("");
  const ntfyServer = serverDraft ?? channels?.ntfy.serverUrl ?? "";
  const ntfyTopic = topicDraft ?? channels?.ntfy.topic ?? "";
  const emailAddress = addressDraft ?? channels?.email.address ?? "";
  useProfileDraft(Boolean(ntfyToken || ntfyClearToken || emailCode ||
    ntfyServer !== (channels?.ntfy.serverUrl ?? "") || ntfyTopic !== (channels?.ntfy.topic ?? "") ||
    emailAddress !== (channels?.email.address ?? "")));

  useEffect(() => {
    if (error || notice) feedbackRef.current?.scrollIntoView({ block: "nearest" });
  }, [error, notice, feedbackFor]);

  function feedback(channel: Channel) {
    if (channel !== feedbackFor || (!error && !notice)) return null;
    return <div ref={feedbackRef} className={error ? "sheet-error-box" : "sheet-section-note"}
      role={error ? "alert" : "status"}>{error || notice}</div>;
  }

  async function run(channel: Channel, key: string, action: () => Promise<void>) {
    if (!isOnline || busy) return;
    setFeedbackFor(channel);
    if (channel === "ntfy") setTopicMissing(false);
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

  function patchChannel(key: Channel, value: boolean) {
    if (!isOnline || readOnly || busy || !channels) return;
    void run(key, `toggle-${key}`, async () => {
      setChannels(await api.updateNotificationChannels({ [key]: value }));
    });
  }

  function connectDevice() {
    if (!isOnline || readOnly || busy || !channels) return;
    const key = channels.webPush.vapidPublicKey;
    if (!key) return;
    void run("webPush", "subscribe", async () => {
      try {
        setChannels(await connectPushDevice(key));
      } catch (err) {
        if (Notification.permission !== "denied") throw err;
        return;
      } finally {
        void refresh();
      }
      setNotice(t("NotificationChannelsSection.deviceConnected"));
    });
  }

  function removeDevice(id: number) {
    if (!isOnline || readOnly || busy) return;
    void run("webPush", `device-${id}`, async () => {
      const updated = await api.deleteWebPushSubscription(id);
      setChannels(updated);
      if (id === currentDevice?.id) {
        await unsubscribeBrowserPush(currentDevice.endpointHash).catch(() => null);
        void refresh();
      }
      setNotice(t("NotificationChannelsSection.deviceRemoved"));
    });
  }

  function sendTest(kind: "webPush" | "ntfy" | "email") {
    if (!isOnline || readOnly || busy) return;
    const test = kind === "webPush" ? api.testWebPush : kind === "ntfy" ? api.testNtfyChannel : api.testEmailChannel;
    void run(kind, `test-${kind}`, async () => {
      await test();
      setNotice(t("NotificationChannelsSection.testSent"));
    });
  }

  function saveNtfy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!channels || !isOnline || readOnly || busy) return;
    const topic = ntfyTopic.trim();
    if (!topic) {
      setFeedbackFor(undefined);
      setTopicMissing(true);
      topicRef.current?.focus({ preventScroll: true });
      requestAnimationFrame(() => topicRef.current?.scrollIntoView({ block: "center" }));
      return;
    }
    const serverUrl = ntfyServer.trim();
    const token = ntfyToken.trim();
    const payload: NtfyChannelRequest = { topic };
    if (serverUrl) payload.serverUrl = serverUrl;
    if (ntfyClearToken) payload.clearToken = true;
    else if (token) payload.token = token;
    void run("ntfy", "save-ntfy", async () => {
      const updated = await api.saveNtfyChannel(payload);
      setChannels(updated);
      setNtfyServer(undefined);
      setNtfyTopic(undefined);
      setNtfyToken("");
      setNtfyClearToken(false);
      setNotice(t("NotificationChannelsSection.ntfySaved"));
    });
  }

  function removeNtfy() {
    if (!isOnline || readOnly || busy) return;
    void run("ntfy", "delete-ntfy", async () => {
      setChannels(await api.deleteNtfyChannel());
      setNtfyServer(undefined);
      setNtfyTopic(undefined);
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
      setFeedbackFor("email");
      setError(t("NotificationChannelsSection.emailRequired"));
      return;
    }
    void run("email", "email-code", async () => {
      const updated = await api.requestEmailVerification({ address });
      setChannels(updated);
      setEmailAddress(undefined);
      setEmailCode("");
      setNotice(t("NotificationChannelsSection.emailCodeSent"));
    });
  }

  function confirmEmailCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!channels || !isOnline || readOnly || busy) return;
    const code = emailCode.trim();
    if (!/^[0-9]{6}$/.test(code)) {
      setFeedbackFor("email");
      setError(t("NotificationChannelsSection.emailCodeInvalid"));
      return;
    }
    void run("email", "email-confirm", async () => {
      const updated = await api.confirmEmailVerification({ code });
      setChannels(updated);
      setEmailAddress(undefined);
      setEmailCode("");
      setNotice(t("NotificationChannelsSection.emailConfirmed"));
    });
  }

  function removeEmail() {
    if (!isOnline || readOnly || busy) return;
    void run("email", "delete-email", async () => {
      setChannels(await api.deleteEmailChannel());
      setEmailAddress(undefined);
      setEmailCode("");
      setNotice(t("NotificationChannelsSection.emailRemoved"));
    });
  }

  const denied = support?.permission === "denied";
  const ios = isIosDevice(navigator);
  const delivery = channels && deliveryStatus(channels);

  return (
    <section className="profile-notifications notification-channels" aria-labelledby={headingId}>
      <h3 className="form-group-label" id={headingId}>{t("NotificationChannelsSection.title")}</h3>
      {delivery && !loadError && isOnline && <div className="sheet-section-note" role="status">
        <strong>{delivery === t("NotificationChannelsSection.off")
          ? t("NotificationChannelsSection.chooseADeliveryMethodToReceiveNotifications")
          : delivery}</strong>
        {topicCount != null && <div>{topicCount
          ? t("NotificationChannelsSection.selected") + " — " + topicCount
          : t("NotificationChannelsSection.chooseWhatToBeRemindedAbout")}</div>}
      </div>}
      {!isOnline && <p className="sheet-section-note" role="status">{t("NotificationChannelsSection.offline")}</p>}
      {readOnly && <p className="sheet-section-note">{t("NotificationChannelsSection.readOnly")}</p>}
      {!channels && loading && <p className="sheet-section-note" role="status">{t("App.loading")}</p>}
      {isOnline && loadError && <div className="sheet-error-box" role="alert">
        <span>{t("NotificationChannelsSection.loadFailed")}</span>
        <button type="button" className="sheet-retry-btn min-h-tap shrink-0" disabled={loading || !!busy}
          onClick={() => void reload()}>{t("App.retry")}</button>
      </div>}
      {channels && (
        <>
          <div className="auto-section notification-channel">
            <div className="auto-section-title"><h4>Telegram</h4></div>
            {channels.telegram.available ? (
              <div className="form-group">
                <ProfileSwitch
                  checked={channels.telegram.enabled}
                  locked={locked}
                  onChange={next => patchChannel("telegram", next)}
                >
                  {t("NotificationChannelsSection.telegramToggle")}
                </ProfileSwitch>
              </div>
            ) : (
              <p className="sheet-section-note">{t("NotificationChannelsSection.telegramUnavailable")}</p>
            )}
            {feedback("telegram")}
          </div>

          <div className="auto-section notification-channel">
            <div className="auto-section-title"><h4>{t("NotificationChannelsSection.webPushTitle")}</h4></div>
            {!channels.webPush.available ? (
              <p className="sheet-section-note">{t("NotificationChannelsSection.webPushUnavailable")}</p>
            ) : (
              <>
                {denied && (
                  <p className="sheet-section-note" role="status">{ios
                    ? t("NotificationChannelsSection.notificationsAreBlockedGoToSettingsNotificationsCheck")
                    : t("NotificationChannelsSection.browserPermissionDenied")}</p>
                )}
                {support && !support.supported && !support.needsIosInstall && !denied && (
                  <p className="sheet-section-note">{t("NotificationChannelsSection.webPushUnsupported")}</p>
                )}
                {support?.needsIosInstall && !denied && (
                  <p className="sheet-section-note">{t("NotificationChannelsSection.addCheckInToYourHomeScreenThen")}</p>
                )}
                {ios && canConnect && support?.permission === "default" && (
                  <p className="sheet-section-note">{t("NotificationChannelsSection.tapConnectThisDeviceThenAllow")}</p>
                )}
                {channels.webPush.subscriptions.length > 0 && (
                  <div className="form-group">
                    <ProfileSwitch
                      checked={channels.webPush.enabled}
                      locked={locked}
                      onChange={next => patchChannel("webPush", next)}
                    >
                      {t("NotificationChannelsSection.webPushToggle")}
                    </ProfileSwitch>
                  </div>
                )}
                {(canConnect || channels.webPush.subscriptions.length > 0) && (
                  <div className="notification-channel-actions flex flex-wrap items-center gap-2">
                    {canConnect && (
                      <button
                        type="button"
                        className="odo-save-btn min-h-tap shrink-0"
                        disabled={locked}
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
                        disabled={locked}
                        onClick={() => sendTest("webPush")}
                      >
                        {busy === "test-webPush" ? t("NotificationChannelsSection.sending") : t("NotificationChannelsSection.sendTest")}
                      </button>
                    )}
                  </div>
                )}
                {channels.webPush.subscriptions.length === 0 ? (
                  <p className="sheet-section-note">{t("NotificationChannelsSection.noDevices")}</p>
                ) : (
                  <>
                    <p className="sheet-section-note">{t("NotificationChannelsSection.connectedDevices")}</p>
                    <ul className="notification-device-list">
                      {channels.webPush.subscriptions.map((device) => (
                        <li key={device.id} className="notification-device-row flex items-center justify-between gap-3">
                          <div className="notification-device-meta grid min-w-0 wrap-anywhere">
                            <strong dir="auto">{device.deviceLabel || t("NotificationChannelsSection.unnamedDevice")}</strong>
                            {device.id === currentDevice?.id && (
                              <span className="push-device-label">{t("NotificationChannelsSection.thisDevice")}</span>
                            )}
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
                            disabled={locked}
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
            {feedback("webPush")}
          </div>

          <div className="form-group notification-channel">
            <button type="button" className="form-cell w-full text-start" aria-expanded={otherMethodsOpen}
              aria-controls={otherMethodsId} onClick={() => setOtherMethodsOpen(open => !open)}>
              <strong>{t("NotificationChannelsSection.otherMethods")}</strong>
            </button>
          </div>
          <div id={otherMethodsId} hidden={!otherMethodsOpen}>
          <DisclosureList>
          <Disclosure className="form-group notification-channel" title="ntfy"
            status={channels.ntfy.available && channels.ntfy.enabled && channels.ntfy.topic ? t("NotificationChannelsSection.on") : t("NotificationChannelsSection.off")}>
            <div className="notification-channel-body grid gap-2">
              <p className="sheet-section-note">{t("NotificationChannelsSection.ntfyDescription")}</p>
              {channels.ntfy.topic && (
                <ProfileSwitch
                  checked={channels.ntfy.enabled}
                  locked={locked}
                  onChange={next => patchChannel("ntfy", next)}
                >
                  {t("NotificationChannelsSection.ntfyToggle")}
                </ProfileSwitch>
              )}
              <form className="notification-channel-form grid gap-2" onSubmit={saveNtfy}>
                <label className="form-cell notification-field">
                  <span>{t("NotificationChannelsSection.ntfyServer")}</span>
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
                <label className="form-cell notification-field">
                  <span>{t("NotificationChannelsSection.ntfyTopic")}</span>
                  <input
                    type="text"
                    ref={topicRef}
                    value={ntfyTopic}
                    aria-required="true"
                    aria-invalid={topicMissing || undefined}
                    aria-describedby={topicMissing ? topicErrorId : undefined}
                    maxLength={64}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={locked}
                    onChange={(event) => { setNtfyTopic(event.currentTarget.value); setTopicMissing(false); }}
                  />
                </label>
                {topicMissing && <div id={topicErrorId} role="alert" className="sheet-error-box">
                  {t("NotificationChannelsSection.topicRequired")}
                </div>}
                <label className="form-cell notification-field">
                  <span>{t("NotificationChannelsSection.ntfyToken")}</span>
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
                    <label className="form-cell notification-check">
                      <Checkbox
                        checked={ntfyClearToken}
                        disabled={locked}
                        onChange={setNtfyClearToken}
                      />
                      <span>{t("NotificationChannelsSection.ntfyClearToken")}</span>
                    </label>
                  </>
                )}
                <div className="notification-channel-actions flex flex-wrap items-center gap-2">
                  <button type="submit" className="odo-save-btn min-h-tap shrink-0" disabled={locked}>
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
              {feedback("ntfy")}
            </div>
          </Disclosure>

          <Disclosure className="form-group notification-channel" title={t("NotificationChannelsSection.emailTitle")}
            status={channels.email.available && channels.email.enabled && channels.email.verified && channels.email.address ? t("NotificationChannelsSection.on") : t("NotificationChannelsSection.off")}>
            <div className="notification-channel-body grid gap-2">
              {!channels.email.available ? (
                <p className="sheet-section-note">{t("NotificationChannelsSection.emailUnavailable")}</p>
              ) : channels.email.verified && channels.email.address ? (
                <>
                  <div className="form-cell notification-channel-address">
                    <strong dir="auto">{channels.email.address}</strong>
                  </div>
                  <ProfileSwitch
                    checked={channels.email.enabled}
                    locked={locked}
                    onChange={next => patchChannel("email", next)}
                  >
                    {t("NotificationChannelsSection.emailToggle")}
                  </ProfileSwitch>
                  <div className="notification-channel-actions flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={locked}
                      onClick={() => sendTest("email")}
                    >
                      {busy === "test-email" ? t("NotificationChannelsSection.sending") : t("NotificationChannelsSection.sendTest")}
                    </button>
                    <button
                      type="button"
                      className="inline-danger-btn"
                      disabled={locked}
                      onClick={removeEmail}
                    >
                      {t("NotificationChannelsSection.removeEmail")}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <form className="notification-channel-form grid gap-2" onSubmit={sendEmailCode}>
                    <label className="form-cell notification-field">
                      <span>{t("NotificationChannelsSection.emailAddress")}</span>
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
                    <div className="notification-channel-actions flex flex-wrap items-center gap-2">
                      <button type="submit" className="odo-save-btn min-h-tap shrink-0" disabled={locked}>
                        {busy === "email-code"
                          ? t("NotificationChannelsSection.sendingCode")
                          : t("NotificationChannelsSection.sendCode")}
                      </button>
                    </div>
                  </form>
                  {channels.email.pendingVerification && (
                    <>
                      <p className="sheet-section-note">
                        {t("NotificationChannelsSection.emailPendingNote", { address: channels.email.address })}
                      </p>
                      <form className="notification-channel-form grid gap-2" onSubmit={confirmEmailCode}>
                        <label className="form-cell notification-field">
                          <span>{t("NotificationChannelsSection.emailCode")}</span>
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
                        <div className="notification-channel-actions flex flex-wrap items-center gap-2">
                          <button type="submit" className="odo-save-btn min-h-tap shrink-0" disabled={locked}>
                            {busy === "email-confirm"
                              ? t("NotificationChannelsSection.confirming")
                              : t("NotificationChannelsSection.confirm")}
                          </button>
                        </div>
                      </form>
                    </>
                  )}
                  {channels.email.address && (
                    <div className="notification-channel-actions flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className="inline-danger-btn"
                        disabled={locked}
                        onClick={removeEmail}
                      >
                        {t("NotificationChannelsSection.removeEmail")}
                      </button>
                    </div>
                  )}
                </>
              )}
              {feedback("email")}
            </div>
          </Disclosure>
          </DisclosureList>
          </div>
        </>
      )}
    </section>
  );
}
