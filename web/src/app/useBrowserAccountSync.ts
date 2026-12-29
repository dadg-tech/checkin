import { useEffect, useLayoutEffect, useState } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { SessionResponse } from "@shared/types";
import { isConnectionError } from "../lib/api.ts";
import {
  browserAccountKey,
  clearBrowserAccount,
  clearLegacyBrowserAccounts,
  loadBrowserAccounts,
  rememberBrowserAccount,
} from "../lib/browser-account.ts";
import {
  clearOfflineEnvelope,
  loadOfflineEnvelope,
  saveOfflineSessionEnvelope,
  sessionFromOfflineEnvelope,
  type OfflineEnvelope,
} from "../lib/offline-envelope.ts";
import { clearOfflineQueueExceptUser, deleteOfflineQueueDatabase } from "../lib/offline-queue.ts";
import { queryKeys } from "../lib/queries.ts";
import { hasTransferOIDCResume, type TransferLink } from "../lib/history-transfer-location.ts";

interface UseBrowserAccountSyncOptions {
  sessionQuery: UseQueryResult<SessionResponse, Error>;
  loggedOutManually: boolean;
  transfer: TransferLink | null;
  isOnline: boolean;
  clearTransfer: (clearLink: boolean) => void;
}

export function useBrowserAccountSync({
  sessionQuery,
  loggedOutManually,
  transfer,
  isOnline,
  clearTransfer,
}: UseBrowserAccountSyncOptions) {
  const queryClient = useQueryClient();
  const [offlineEnvelope, setOfflineEnvelope] = useState<OfflineEnvelope | null>(() => loadOfflineEnvelope());
  const offlineSession = !sessionQuery.data && offlineEnvelope && !loggedOutManually &&
    transfer === null && (!isOnline || isConnectionError(sessionQuery.error))
    ? sessionFromOfflineEnvelope(offlineEnvelope)
    : undefined;
  const sessionData = sessionQuery.data ?? offlineSession;
  const sessionUser = sessionData?.authenticated ? sessionData.user : null;
  const sessionAccount = sessionUser?.id ?? null;
  const [browserAccount, setBrowserAccount] = useState<number | null | undefined>(undefined);
  const browserAccountReady = browserAccount === sessionAccount;

  useLayoutEffect(() => {
    if (!sessionData || browserAccountReady) return;
    const previous = browserAccount === undefined
      ? loadBrowserAccounts()
      : browserAccount === null ? [] : [browserAccount];
    if (browserAccount === undefined && previous.length === 0) {
      clearLegacyBrowserAccounts(sessionAccount);
      if (sessionAccount !== null && !hasTransferOIDCResume()) clearTransfer(false);
    }
    const departed = previous.filter(account => account !== sessionAccount);
    for (const account of departed) clearBrowserAccount(account);
    if (departed.length > 0 && !(browserAccount === undefined && hasTransferOIDCResume())) {
      // A link opened in a new page is independent of an earlier account's saved token.
      clearTransfer(browserAccount !== undefined);
    }
    if (sessionAccount !== null && browserAccount !== null &&
        browserAccount !== undefined && browserAccount !== sessionAccount) {
      clearOfflineEnvelope();
      setOfflineEnvelope(null);
      void deleteOfflineQueueDatabase();
    }
    if (sessionAccount !== null) void clearOfflineQueueExceptUser(sessionAccount);
    rememberBrowserAccount(sessionAccount);
    setBrowserAccount(sessionAccount);
  }, [Boolean(sessionData), sessionAccount, browserAccount, browserAccountReady, clearTransfer]);

  useEffect(() => {
    const onAccountChange = (event: StorageEvent) => {
      if (event.key !== browserAccountKey || event.oldValue === null) return;
      clearTransfer(true);
      void queryClient.invalidateQueries({ queryKey: queryKeys.session });
    };
    window.addEventListener("storage", onAccountChange);
    return () => window.removeEventListener("storage", onAccountChange);
  }, [clearTransfer, queryClient]);

  useEffect(() => {
    const live = sessionQuery.data;
    if (!live) return;
    if (!live.authenticated || !live.user) {
      clearOfflineEnvelope();
      setOfflineEnvelope(null);
      return;
    }
    if (live.cars) {
      saveOfflineSessionEnvelope({ user: live.user, access: live.access, features: live.features, cars: live.cars });
    }
  }, [sessionQuery.data]);

  return {
    offlineEnvelope,
    offlineSession,
    sessionData,
    sessionAccount,
    browserAccountReady,
  };
}
