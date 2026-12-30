import { locale, t } from '../lib/i18n.ts';
import "../styles/garage.css";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { keepPreviousData, useInfiniteQuery, useIsFetching, useMutation, useQuery, useQueryClient, type UseInfiniteQueryResult } from "@tanstack/react-query";
import type { AdminIdentity, AdminInvite, AdminSummary, AdminUser, SessionResponse } from "@shared/types";
import { api, getErrorMessage } from "../lib/api.ts";
import { onAdminSession } from "../lib/api/http.ts";
import { queryKeys, useDevLoginMutation } from "../lib/queries.ts";
import { adminSections, type AdminSection } from "../lib/admin-navigation.ts";
import { BrandMark, Icon, SearchIcon } from "./Icons.tsx";
import { forgetIssuedInvite, inviteKey, InviteSection } from "./InviteSection.tsx";
import { ProductAnalytics } from "./ProductAnalytics.tsx";
import "./AdminPanel.css";
import { AdminSystem } from "./AdminSystem.tsx";

const adminLabels = {
  users: t("AdminPanel.members"),
  invites: t("AdminPanel.invitations"),
  analytics: t("AdminPanel.analytics"),
  ops: t("AdminPanel.system"),
};

type PanelProps = {
  userId: number;
  isOnline: boolean;
  invitationsEnabled: boolean;
  section: AdminSection;
  onNavigate: (section: AdminSection) => void;
  onExit: () => void;
};
const queryOptions = { gcTime: 0, retry: false, networkMode: "always" } as const;

function useRowErrors() {
  const [errors, setErrors] = useState<Record<number, string>>({});
  const setError = (id: number, message: string) =>
    setErrors((prev) => ({ ...prev, [id]: message }));
  const clearError = (id: number) =>
    setErrors((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  return { errors, setError, clearError };
}

function RowError({ message, onDismiss }: { message?: string; onDismiss: () => void }) {
  if (!message) return null;
  return (
    <div className="sheet-error-box admin-row-error" role="alert">
      <span>{message}</span>
      <button type="button" className="admin-dismiss-btn" aria-label={t("AdminPanel.dismissError")}
        onClick={(event) => {
          event.currentTarget.closest("li")?.focus({ preventScroll: true });
          onDismiss();
        }}><Icon name="close" size={16} /></button>
    </div>
  );
}

export default function AdminPanel({ authModes, dadgLinked, inMiniApp, ...panel }: PanelProps & {
  authModes: SessionResponse["authModes"];
  dadgLinked: boolean;
  inMiniApp: boolean;
}) {
  const [locked, setLocked] = useState(false);
  const client = useQueryClient();
  const devLogin = useDevLoginMutation();
  useEffect(() => {
    if (locked) {
      client.removeQueries({ queryKey: queryKeys.admin(panel.userId) });
      return;
    }
    let timer: number | undefined;
    const unsubscribe = onAdminSession((seconds) => {
      window.clearTimeout(timer);
      if (seconds <= 0) setLocked(true);
      else timer = window.setTimeout(() => setLocked(true), seconds * 1000);
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [client, locked, panel.userId]);

  if (!locked) return <AdminContent {...panel} />;
  return (
    <main className="auth-screen">
      <div className="auth-card">
        <h1 className="auth-title">{t("AdminPanel.confirmSignIn")}</h1>
        <p className="auth-subtitle" role="status">
          {inMiniApp ? t("AdminPanel.reopenMiniApp") : t("AdminPanel.garageStillOpen")}
        </p>
        <div className="auth-actions flex flex-col gap-3">
          {!inMiniApp && authModes.dadgId && dadgLinked && (
            <a className="auth-primary-btn" href={`/api/v1/auth/dadg/login?reauth=1&return_to=${encodeURIComponent(panel.section.path)}`}>
              {t("AuthScreen.signInWithDadgId")}
            </a>
          )}
          {!inMiniApp && authModes.telegramOidc && (
            <a className="auth-secondary-btn" href={`/api/v1/auth/telegram/login?admin=${panel.section.id}`}>
              {t("AuthScreen.signInWithTelegram")}
            </a>
          )}
          {authModes.devBypass && (
            <button type="button" className="auth-secondary-btn" disabled={devLogin.isPending}
              onClick={() => devLogin.mutate(undefined, { onSuccess: () => setLocked(false) })}>
              {t("AuthScreen.localSignInDev")}
            </button>
          )}
          {devLogin.error && <p role="alert">{getErrorMessage(devLogin.error)}</p>}
          <button type="button" className="auth-secondary-btn" onClick={panel.onExit}>{t("AdminPanel.backToGarage")}</button>
        </div>
      </div>
    </main>
  );
}

function AdminContent({ userId, isOnline, invitationsEnabled, section, onNavigate, onExit }: PanelProps) {
  const view = section.id;
  const client = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const adminFetching = useIsFetching({ queryKey: queryKeys.admin(userId) });
  const invitesFetching = useIsFetching({ queryKey: inviteKey(userId) });
  const refreshing = adminFetching + invitesFetching > 0;
  const summary = useQuery({
    ...queryOptions,
    queryKey: [...queryKeys.admin(userId), "summary"],
    queryFn: ({ signal }) => api.adminSummary(signal),
    enabled: isOnline && (view === "users" || view === "invites"),
  });

  useEffect(() => {
    const previousTitle = document.title;
    document.title = t("AdminPanel.valueBetaManagementCheckIn", { value: adminLabels[section.id] });
    heading.current?.focus({ preventScroll: true });
    return () => { document.title = previousTitle; };
  }, [section]);

  function refresh() {
    void client.invalidateQueries({ queryKey: queryKeys.admin(userId) });
    if (view === "invites") void client.invalidateQueries({ queryKey: inviteKey(userId) });
  }

  const stats = summary.error && isOnline
    ? <LoadError error={summary.error} retry={summary.refetch} disabled={summary.isFetching} />
    : <Summary view={view} data={summary.data} busy={isOnline && !summary.data} />;

  return (
    <section className="admin-page" aria-label={t("AdminPanel.betaManagement")}>
      <div className="admin-brand">
        <BrandMark />
        <div>{t("AdminPanel.checkIn")}<span>{t("AdminPanel.betaManagement")}</span></div>
      </div>
      <button type="button" className="admin-exit" onClick={onExit}>
        <Icon name="back" size={18} /> {t("AdminPanel.backToGarage")}
      </button>
      <nav className="admin-nav" aria-label={t("AdminPanel.adminSections")}>
        {adminSections.map((item) => (
          <a key={item.id} href={item.path} aria-current={section === item ? "page" : undefined}
            onClick={(event) => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
              event.preventDefault();
              onNavigate(item);
            }}>
            <Icon name={item.icon} size={19} />
            {adminLabels[item.id]}
          </a>
        ))}
      </nav>
      <h1 className="admin-title" ref={heading} tabIndex={-1}>
        <span className="admin-mobile-title">{t("AdminPanel.betaManagement")}</span>
        <span className="admin-section-title">{adminLabels[section.id]}</span>
      </h1>
      <button type="button" className="admin-refresh" aria-label={t("AdminPanel.refresh")} aria-busy={refreshing}
        aria-disabled={!isOnline || refreshing} onClick={() => { if (isOnline && !refreshing) refresh(); }}>
        <Icon name="repeat" size={17} /> {refreshing ? t("AdminPanel.refreshing") : t("AdminPanel.refresh")}
      </button>
      <main className="admin-panel">
        {!isOnline && <p className="admin-offline" role="status">{t("AdminPanel.connectToTheInternetToManageTheBeta")}</p>}
        <div className="admin-view" hidden={view !== "users"}>
          {view === "users" && stats}
          <Members userId={userId} enabled={isOnline && view === "users"} />
        </div>
        <div className="admin-view" hidden={view !== "invites"}>
          {view === "invites" && stats}
          <Invitations userId={userId} invitationsEnabled={invitationsEnabled} enabled={isOnline && view === "invites"} />
        </div>
        <div className="admin-view" hidden={view !== "analytics"}>
          <ProductAnalytics userId={userId} enabled={isOnline && view === "analytics"} />
        </div>
        {view === "ops" && <div className="admin-view">
          <AdminSystem userId={userId} enabled={isOnline} />
        </div>}
      </main>
    </section>
  );
}

function Summary({ view, data, busy }: { view: AdminSection["id"]; data?: AdminSummary; busy: boolean }) {
  const stats = view === "users"
    ? { [t("AdminPanel.total")]: data?.users, [t("AdminPanel.club")]: data?.clubMembers, [t("AdminPanel.guests")]: data?.invitedGuests, [t("AdminPanel.readOnly")]: data?.readOnlyUsers }
    : { [t("AdminPanel.active")]: data?.activeInvites, [t("AdminPanel.accepted")]: data?.redeemedInvites, [t("AdminPanel.revoked")]: data?.revokedInvites };
  return (
    <dl className="admin-stats tnum" aria-label={t("AdminPanel.summary")} aria-busy={busy || undefined}>
      {Object.entries(stats).map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value ?? "—"}</dd></div>
      ))}
    </dl>
  );
}

type ViewProps = { userId: number; enabled: boolean };

function Members({ userId, enabled }: ViewProps) {
  const [search, setSearch] = useState("");
  const [q, setQuery] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 240);
    return () => window.clearTimeout(timer);
  }, [search]);

  const searchInput = useRef<HTMLInputElement>(null);
  const { errors, setError, clearError } = useRowErrors();
  const result = useInfiniteQuery({
    ...queryOptions,
    queryKey: [...queryKeys.admin(userId), "users", q],
    gcTime: q ? 0 : 5 * 60_000,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => api.adminUsers(q, pageParam, signal),
    getNextPageParam: (page, _, offset) => page.hasMore ? offset + page.users.length : undefined,
    enabled,
    placeholderData: keepPreviousData,
  });
  const users = useMemo(
    () => uniqueRows(result.data?.pages.flatMap((page) => page.users) ?? []),
    [result.data],
  );
  const changing = search.trim() !== q || result.isPlaceholderData;
  const busy = changing || result.isFetching;

  return (
    <>
      <div className="admin-search">
        <SearchIcon size={18} />
        <input
          ref={searchInput}
          type="search"
          value={search}
          readOnly={!enabled}
          autoComplete="off"
          aria-label={t("AdminPanel.nameOrTelegramID")}
          placeholder={t("AdminPanel.nameOrTelegramID")}
          onChange={(event) => setSearch(Array.from(event.target.value).slice(0, 100).join(""))}
        />
        {search && (
          <button
            type="button"
            className="admin-search-clear"
            aria-label={t("AdminPanel.clearSearch")}
            disabled={!enabled}
            onClick={() => {
              setSearch("");
              setQuery("");
              searchInput.current?.focus();
            }}
          >
            <Icon name="close" size={16} />
          </button>
        )}
      </div>
      <Results query={result} isOnline={enabled} busy={busy} empty={!users.length} message={t("AdminPanel.noMembersFound")}>
        {users.map((user) => (
          <li key={user.id} tabIndex={-1}>
            <div className="admin-heading">
              <strong dir="auto">{user.displayName || t("AdminPanel.telegramAccount")}{user.id === userId && t("AdminPanel.you")}</strong>
              <span className="admin-badge" data-active={user.accessStatus === "club_member"}>{accessLabel(user.accessStatus)}</span>
            </div>
            <span className="admin-detail tnum">ID {user.telegramId} · {accessSourceLabel(user)} {t("AdminPanel.since")} {date(user.createdAt)}</span>
            {user.whitelistNote.trim() && <p className="admin-note" dir="auto">{user.whitelistNote.trim()}</p>}
            <div className="admin-actions">
              <span className="admin-car-count">{t("AdminPanel.activeCars")} {user.activeCarCount}</span>
              <WhitelistControl
                userId={userId}
                user={user}
                isOnline={enabled && !changing}
                onError={(message) => setError(user.id, message)}
                onClearError={() => clearError(user.id)}
              />
            </div>
            <RowError message={errors[user.id]} onDismiss={() => clearError(user.id)} />
          </li>
        ))}
      </Results>
    </>
  );
}

function accessLabel(status: AdminUser["accessStatus"]) {
  switch (status) {
    case "club_member":
      return t("AdminPanel.club");
    case "invited_guest":
      return t("AdminPanel.guest");
    default:
      return t("AdminPanel.readOnly");
  }
}

function accessSourceLabel(user: AdminUser) {
  switch (user.accessSource) {
    case "owner":
      return t("AdminPanel.owner");
    case "whitelist":
      return user.whitelistLocked ? t("AdminPanel.permanentAccessServer") : t("AdminPanel.permanentAccess");
    case "channel":
      return t("AdminPanel.telegramChannel");
    case "invite":
      return t("AdminPanel.invitationOrHistoryTransfer");
    case "none":
      return t("AdminPanel.readOnlyAccess");
  }
}

function WhitelistControl({ userId, user, isOnline, onError, onClearError }: {
  userId: number;
  user: AdminUser;
  isOnline: boolean;
  onError: (message: string) => void;
  onClearError: () => void;
}) {
  const [note, setNote] = useState(user.whitelistNote);
  const noteId = useId();
  if (user.accessSource === "owner") return <span className="admin-detail">{t("AdminPanel.ownerPermissionsAreSetOnTheServer")}</span>;
  if (user.whitelistLocked) return <span className="admin-detail">{t("AdminPanel.permanentAccessIsEnforcedByTheServer")}</span>;
  const enable = !user.whitelisted;
  return (
    <ConfirmAction
      key={String(user.whitelisted)}
      userId={userId}
      disabled={!isOnline}
      label={enable ? t("AdminPanel.grantAccess") : t("AdminPanel.removeAccess")}
      question={enable ? t("AdminPanel.grantPermanentAccessWithoutASubscriptionTheMember") : t("AdminPanel.removePermanentAccessChannelMembershipAndInvitationsWill")}
      onOpen={() => setNote(user.whitelistNote)}
      onConfirm={() => api.setUserWhitelist(user.id, enable ? { whitelisted: true, note: note.trim() } : { whitelisted: false })}
      onError={onError}
      onClearError={onClearError}
      extraContent={enable ? (pending) => (
        <div className="admin-note-field">
          <label htmlFor={noteId}>{t("AdminPanel.noteOptional")}</label>
          <span className="tnum" id={noteId + "-count"}>{Array.from(note).length} {t("AdminPanel.of200")}</span>
          <input
            id={noteId}
            type="text"
            aria-describedby={noteId + "-count"}
            readOnly={pending || !isOnline}
            value={note}
            placeholder={t("AdminPanel.forExampleWhyAccessWasGranted")}
            onChange={(event) => setNote(Array.from(event.target.value).slice(0, 200).join(""))}
          />
        </div>
      ) : undefined}
    />
  );
}

function Invitations({ userId, enabled, invitationsEnabled }: ViewProps & { invitationsEnabled: boolean }) {
  const client = useQueryClient();
  const { errors, setError, clearError } = useRowErrors();
  const result = useInfiniteQuery({
    ...queryOptions,
    queryKey: [...queryKeys.admin(userId), "invites"],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => api.adminInvites(pageParam, signal),
    getNextPageParam: (page, _, offset) => page.hasMore ? offset + page.invites.length : undefined,
    enabled,
  });
  const invites = useMemo(
    () => uniqueRows(result.data?.pages.flatMap((page) => page.invites) ?? []),
    [result.data],
  );
  return (
    <>
      {invitationsEnabled ? (
        <InviteSection userId={userId} isOnline={enabled} onCreated={() =>
          void client.invalidateQueries({ queryKey: queryKeys.admin(userId) })} />
      ) : <p className="sheet-section-note">{t("AdminPanel.theBotCannotIssueInvitationLinksRightNow")}</p>}
      <Results query={result} isOnline={enabled} busy={result.isFetching} empty={!invites.length} message={t("AdminPanel.noInvitationsYet")}>
        {invites.map((invite) => (
          <InviteRow
            key={invite.id}
            invite={invite}
            userId={userId}
            isOnline={enabled}
            error={errors[invite.id]}
            onError={(message) => setError(invite.id, message)}
            onClearError={() => clearError(invite.id)}
          />
        ))}
      </Results>
    </>
  );
}

// A new member or invitation can shift offsets between two page requests.
function uniqueRows<T extends { id: number }>(rows: T[]) {
  return Array.from(new Map(rows.map((row) => [row.id, row])).values());
}

function date(value: string) {
  return new Date(value).toLocaleDateString(locale);
}

function dateTime(value: string) {
  return new Date(value).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
}

function identity(user: AdminIdentity) {
  if (user.telegramId === 0) return <bdi>{user.displayName}</bdi>;
  return <>{user.displayName && <><bdi>{user.displayName}</bdi> · </>}ID {user.telegramId}</>;
}

function InviteRow({ invite, userId, isOnline, error, onError, onClearError }: {
  invite: AdminInvite;
  userId: number;
  isOnline: boolean;
  error?: string;
  onError: (message: string) => void;
  onClearError: () => void;
}) {
  const client = useQueryClient();
  const active = !invite.redeemedAt && !invite.revokedAt && !invite.expired;
  useEffect(() => {
    if (!active) forgetIssuedInvite(client, userId, invite.id);
  }, [active, client, userId, invite.id]);

  async function revoke() {
    await api.revokeInvite(invite.id);
    forgetIssuedInvite(client, userId, invite.id);
  }
  return (
    <li className="admin-invite" tabIndex={-1}>
      <div className="admin-heading">
        <strong>{t("AdminPanel.invitation")}{invite.id}</strong>
        <span className="admin-badge" data-active={active}>
          {invite.revokedAt ? t("AdminPanel.revoked2") : invite.redeemedAt ? t("AdminPanel.accepted2") : invite.expired ? t("AdminPanel.expired") : t("AdminPanel.active2")}
        </span>
      </div>
      <span className="admin-detail">{t("AdminPanel.createdBy")} {identity(invite.creator)}</span>
      {invite.redeemedBy && <span className="admin-detail">{t("AdminPanel.member")} {identity(invite.redeemedBy)}</span>}
      <div className="admin-actions">
        <div className="admin-dates">
          <span>{t("AdminPanel.created")} <time dateTime={invite.createdAt}>{dateTime(invite.createdAt)}</time></span>
          {invite.redeemedAt && <span> {t("AdminPanel.accepted3")} <time dateTime={invite.redeemedAt}>{dateTime(invite.redeemedAt)}</time></span>}
          {invite.revokedAt && <span> {t("AdminPanel.revoked3")} <time dateTime={invite.revokedAt}>{dateTime(invite.revokedAt)}</time></span>}
        </div>
        {active && (
          <ConfirmAction
            userId={userId}
            disabled={!isOnline}
            danger
            label={t("AdminPanel.revoke")}
            question={t("AdminPanel.revokeInvitationIdTheLinkWillStopWorking", { id: invite.id })}
            onConfirm={revoke}
            onError={onError}
            onClearError={onClearError}
          />
        )}
      </div>
      <RowError message={error} onDismiss={onClearError} />
    </li>
  );
}

function ConfirmAction({
  userId, label, question, disabled, danger, onConfirm,
  onOpen, onError, onClearError, extraContent,
}: {
  userId: number; label: string; question: string; disabled: boolean; danger?: boolean;
  onConfirm: () => Promise<void>;
  onOpen?: () => void;
  onError?: (message: string) => void;
  onClearError?: () => void;
  extraContent?: (pending: boolean) => ReactNode;
}) {
  const client = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const questionId = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const change = useMutation({
    mutationFn: onConfirm,
    networkMode: "always",
    onMutate: () => {
      onClearError?.();
    },
    onError: (error) => {
      onError?.(getErrorMessage(error));
    },
    onSettled: () => client.invalidateQueries({ queryKey: queryKeys.admin(userId) }),
    onSuccess: () => setConfirm(false),
  });
  return (
    <>
      <button ref={opener} type="button" className="admin-action" data-danger={danger}
        hidden={confirm} disabled={disabled || change.isPending}
        onClick={() => {
          onClearError?.();
          onOpen?.();
          setConfirm(true);
        }}>{label}</button>
      {confirm && (
        <div className="admin-confirm" role="group" aria-labelledby={questionId}>
          <p id={questionId}>{question}</p>
          {extraContent?.(change.isPending)}
          <div>
            <button autoFocus type="button" className="sheet-nav-btn" disabled={change.isPending}
              onClick={() => {
                change.reset();
                setConfirm(false);
                requestAnimationFrame(() => opener.current?.focus());
              }}>{t("AdminPanel.cancel")}</button>
            <button type="button" className="admin-action" data-danger={danger} disabled={disabled || change.isPending}
              onClick={(event) => {
                event.currentTarget.closest("li")?.focus({ preventScroll: true });
                change.mutate();
              }}>{change.isPending ? t("AdminPanel.saving") : t("AdminPanel.confirm")}</button>
          </div>
        </div>
      )}
    </>
  );
}

function LoadError({ error, retry, disabled }: { error: Error; retry: () => void; disabled?: boolean }) {
  return (
    <div className="sheet-error-box" role="alert">
      <span>{getErrorMessage(error)}</span>
      <button type="button" className="sheet-retry-btn" disabled={disabled} onClick={() => retry()}>{t("AdminPanel.retry")}</button>
    </div>
  );
}

function Results({ query, isOnline, busy, children, empty, message }: {
  query: UseInfiniteQueryResult;
  isOnline: boolean;
  busy?: boolean;
  children: ReactNode; empty: boolean; message: string;
}) {
  const list = useRef<HTMLUListElement>(null);
  const pendingFocus = useRef<HTMLElement | null>(null);
  function loadMore() {
    pendingFocus.current = list.current?.querySelector("li:last-child") ?? null;
    pendingFocus.current?.focus({ preventScroll: true });
    void query.fetchNextPage();
  }
  useEffect(() => {
    if (query.isFetchingNextPage) return;
    const last = pendingFocus.current;
    pendingFocus.current = null;
    if (!last || document.activeElement !== last) return;
    const next = last.nextElementSibling ?? list.current?.nextElementSibling?.querySelector("button");
    if (next instanceof HTMLElement) next.focus();
  }, [query.isFetchingNextPage, query.dataUpdatedAt, query.errorUpdatedAt]);
  if (query.isPending) {
    if (!isOnline) return null;
    return <p className="admin-empty" role="status">{t("AdminPanel.loading")}</p>;
  }
  if (query.error && empty) {
    return isOnline ? <LoadError error={query.error} retry={query.refetch} disabled={query.isFetching} /> : null;
  }
  if (empty) return <p className="admin-empty" role="status">{message}</p>;
  return (
    <>
      <ul ref={list} className="form-group admin-list" aria-busy={busy || undefined} data-busy={busy || undefined}>{children}</ul>
      {query.error && isOnline ? (
        <LoadError error={query.error} retry={query.isFetchNextPageError ? loadMore : query.refetch} disabled={busy} />
      ) : query.hasNextPage && (
        <button type="button" className="admin-action" disabled={!isOnline || busy} onClick={loadMore}>
          {query.isFetchingNextPage ? t("AdminPanel.loading") : t("AdminPanel.showMore")}
        </button>
      )}
    </>
  );
}
