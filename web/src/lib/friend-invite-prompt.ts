import type { InviteStatus } from "@shared/types";

export type FriendInviteMoment = "estimate_review" | "dossier_share";

export const FRIEND_INVITE_DISMISS_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;
export const friendInviteDismissPrefix = "checkin:friend-invite-prompt:dismissed:";

export interface FriendInvitePromptStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface FriendInvitePromptOptions {
  now?: number;
  storage?: FriendInvitePromptStorage | null;
}

export interface FriendInvitePromptEligibility {
  moment: FriendInviteMoment | null;
  readOnly: boolean;
  invitationsEnabled: boolean;
  inviteStatus?: Pick<InviteStatus, "remaining"> | null;
  dismissed: boolean;
}

function storageOrNull(): FriendInvitePromptStorage | null {
  try {
    return typeof window === "undefined" || !window.localStorage ? null : window.localStorage;
  } catch {
    return null;
  }
}

function resolveStorage(options: FriendInvitePromptOptions) {
  return "storage" in options ? options.storage ?? null : storageOrNull();
}

export function friendInviteDismissKey(userId: number) {
  return `${friendInviteDismissPrefix}${userId}`;
}

export function hasAvailableInvite(status: Pick<InviteStatus, "remaining"> | null | undefined) {
  if (!status) return false;
  return status.remaining === null || status.remaining > 0;
}

export function canShowFriendInvitePrompt(eligibility: FriendInvitePromptEligibility) {
  return eligibility.moment !== null
    && !eligibility.readOnly
    && eligibility.invitationsEnabled
    && !eligibility.dismissed
    && hasAvailableInvite(eligibility.inviteStatus);
}

export function isFriendInvitePromptDismissed(userId: number, options: FriendInvitePromptOptions = {}) {
  if (!Number.isSafeInteger(userId) || userId <= 0) return true;
  const storage = resolveStorage(options);
  if (!storage) return false;
  const now = options.now ?? Date.now();
  const key = friendInviteDismissKey(userId);
  try {
    const raw = storage.getItem(key);
    if (!raw) return false;
    const dismissedAt = Number(raw);
    if (!Number.isFinite(dismissedAt) || dismissedAt <= 0) {
      storage.removeItem(key);
      return false;
    }
    if (dismissedAt > now) return true;
    if (now - dismissedAt >= FRIEND_INVITE_DISMISS_COOLDOWN_MS) {
      storage.removeItem(key);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function dismissFriendInvitePrompt(userId: number, options: FriendInvitePromptOptions = {}) {
  if (!Number.isSafeInteger(userId) || userId <= 0) return false;
  const storage = resolveStorage(options);
  if (!storage) return false;
  try {
    storage.setItem(friendInviteDismissKey(userId), String(options.now ?? Date.now()));
    return true;
  } catch {
    return false;
  }
}
