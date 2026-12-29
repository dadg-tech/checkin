import { isRecord } from "../domain/types";
import type { ToolPayload } from "../domain/types";

type ShapeMatcher = (data: ToolPayload, toolName: string) => boolean;
type Renderer<T> = (data: T, toolName: string) => void;

interface ViewEntry {
  matches: ShapeMatcher;
  render: Renderer<ToolPayload>;
}

// Payloads include legacy responses without a tool name. Register their
// recognizable shapes in order, keeping more specific matches first.
export function view<T extends object>(
  matches: ShapeMatcher,
  render: Renderer<T>,
): ViewEntry {
  return { matches, render: (data, toolName) => render(data as T, toolName) };
}

export class ViewRegistry {
  constructor(
    views: readonly ViewEntry[],
    fallback: Renderer<unknown>,
    empty: () => void,
    hostError: (text: string, toolName: string) => void,
  ) {
    this.views = views;
    this.fallback = fallback;
    this.empty = empty;
    this.hostError = hostError;
  }

  private readonly views: readonly ViewEntry[];
  private readonly fallback: Renderer<unknown>;
  private readonly empty: () => void;
  readonly hostError: (text: string, toolName: string) => void;

  render(data: unknown, toolName: string) {
    if (data == null || (isRecord(data) && Object.keys(data).length === 0)) {
      this.empty();
      return;
    }
    if (isRecord(data)) {
      const entry = this.views.find((view) => view.matches(data, toolName));
      if (entry) {
        entry.render(data, toolName);
        return;
      }
    }
    this.fallback(data, toolName);
  }
}
