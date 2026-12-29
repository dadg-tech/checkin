export type WorkspaceShortcut =
  | { kind: "search" }
  | { kind: "new-record" }
  | { kind: "new-expense" }
  | { kind: "section"; index: number }
  | { kind: "help" };

export interface ShortcutEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  target?: unknown;
}

export interface ShortcutContext {
  readOnly: boolean;
  mac: boolean;
  sectionCount: number;
  overlayOpen: boolean;
}

export function isEditableShortcutTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  const tag = element.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (element.isContentEditable) return true;
  const editable = element.getAttribute?.("contenteditable");
  return editable === "" || editable === "true";
}

export function resolveWorkspaceShortcut(event: ShortcutEvent, context: ShortcutContext): WorkspaceShortcut | null {
  if (event.defaultPrevented || event.isComposing || context.overlayOpen) return null;
  if (isEditableShortcutTarget(event.target)) return null;
  const key = event.key;
  if (event.metaKey || event.ctrlKey) {
    const searchModifier = context.mac
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey;
    if (searchModifier && !event.shiftKey && !event.altKey && key.toLowerCase() === "k") {
      return { kind: "search" };
    }
    return null;
  }
  if (event.altKey) return null;
  if (key === "?") return { kind: "help" };
  const lower = key.toLowerCase();
  if (lower === "n") return context.readOnly ? null : { kind: "new-record" };
  if (lower === "e") return context.readOnly ? null : { kind: "new-expense" };
  if (/^[1-9]$/.test(key)) {
    const index = Number(key) - 1;
    if (index < context.sectionCount) return { kind: "section", index };
  }
  return null;
}
