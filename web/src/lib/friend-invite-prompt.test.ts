import assert from "node:assert/strict";
import test from "node:test";
import {
  FRIEND_INVITE_DISMISS_COOLDOWN_MS,
  canShowFriendInvitePrompt,
  dismissFriendInvitePrompt,
  hasAvailableInvite,
  isFriendInvitePromptDismissed,
  type FriendInvitePromptStorage,
} from "./friend-invite-prompt.ts";

function storage() {
  const values = new Map<string, string>();
  const store: FriendInvitePromptStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
  return { store, values };
}

const base = {
  moment: "estimate_review" as const,
  readOnly: false,
  invitationsEnabled: true,
  inviteStatus: { remaining: 2 },
  dismissed: false,
};

test("eligibility requires a completed moment, enabled invitations and an available invite", () => {
  assert.equal(canShowFriendInvitePrompt(base), true);
  assert.equal(canShowFriendInvitePrompt({ ...base, moment: "dossier_share" }), true);
  assert.equal(canShowFriendInvitePrompt({ ...base, inviteStatus: { remaining: null } }), true);
  assert.equal(canShowFriendInvitePrompt({ ...base, moment: null }), false);
  assert.equal(canShowFriendInvitePrompt({ ...base, dismissed: true }), false);
  assert.equal(canShowFriendInvitePrompt({ ...base, inviteStatus: null }), false);
  assert.equal(canShowFriendInvitePrompt({ ...base, inviteStatus: undefined }), false);
});

test("read-only mode and disabled invitations suppress the prompt", () => {
  assert.equal(canShowFriendInvitePrompt({ ...base, readOnly: true }), false);
  assert.equal(canShowFriendInvitePrompt({ ...base, invitationsEnabled: false }), false);
});

test("no-invites state suppresses the prompt", () => {
  assert.equal(hasAvailableInvite({ remaining: 0 }), false);
  assert.equal(hasAvailableInvite({ remaining: 1 }), true);
  assert.equal(hasAvailableInvite({ remaining: null }), true);
  assert.equal(canShowFriendInvitePrompt({ ...base, inviteStatus: { remaining: 0 } }), false);
});

test("dismiss persists per account for the cooldown and expires afterwards", () => {
  const { store } = storage();
  const now = 1_700_000_000_000;
  assert.equal(isFriendInvitePromptDismissed(7, { now, storage: store }), false);
  assert.equal(dismissFriendInvitePrompt(7, { now, storage: store }), true);
  assert.equal(isFriendInvitePromptDismissed(7, { now: now + 1_000, storage: store }), true);
  assert.equal(isFriendInvitePromptDismissed(8, { now: now + 1_000, storage: store }), false);
  assert.equal(
    isFriendInvitePromptDismissed(7, { now: now + FRIEND_INVITE_DISMISS_COOLDOWN_MS - 1, storage: store }),
    true,
  );
  assert.equal(
    isFriendInvitePromptDismissed(7, { now: now + FRIEND_INVITE_DISMISS_COOLDOWN_MS, storage: store }),
    false,
  );
  assert.equal(isFriendInvitePromptDismissed(7, { now: now + FRIEND_INVITE_DISMISS_COOLDOWN_MS + 1, storage: store }), false);
});

test("malformed or unavailable dismissal storage never blocks the prompt", () => {
  const { store, values } = storage();
  values.set("checkin:friend-invite-prompt:dismissed:7", "not-a-timestamp");
  assert.equal(isFriendInvitePromptDismissed(7, { now: 1_000, storage: store }), false);
  assert.equal(values.has("checkin:friend-invite-prompt:dismissed:7"), false);
  assert.equal(isFriendInvitePromptDismissed(7, { now: 1_000, storage: null }), false);
  assert.equal(dismissFriendInvitePrompt(7, { now: 1_000, storage: null }), false);
  assert.equal(dismissFriendInvitePrompt(0, { now: 1_000, storage: store }), false);
  assert.equal(isFriendInvitePromptDismissed(0, { now: 1_000, storage: store }), true);
});

test("dismissal survives a reload through the browser localStorage default", (t) => {
  const values = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true, value: Object.assign(new EventTarget(), { localStorage }),
  });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  const now = 1_700_000_000_000;
  assert.equal(dismissFriendInvitePrompt(42, { now }), true);
  assert.equal(isFriendInvitePromptDismissed(42, { now: now + 60_000 }), true);
  assert.equal(isFriendInvitePromptDismissed(43, { now: now + 60_000 }), false);
});
