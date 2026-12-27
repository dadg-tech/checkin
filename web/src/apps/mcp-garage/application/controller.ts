import { errorMessage } from "../domain/format";
import type {
  ActionTrigger,
  McpBridgePort,
  ViewActions,
  WidgetSurface,
} from "../domain/ports";
import { isRecord } from "../domain/types";
import type { HostEvent, ToolArguments, WriteReceipt } from "../domain/types";
import type { ViewRegistry } from "./view-registry";

interface Snapshot {
  data: unknown;
  toolName: string;
  carId: number | null;
}

function readCarId(input: unknown): number | null {
  const raw = isRecord(input) ? input.carId : undefined;
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw === "string" && /^[1-9]\d{0,15}$/.test(raw)) {
    const id = Number(raw);
    if (Number.isSafeInteger(id)) return id;
  }
  return null;
}

interface CryptoSource {
  randomUUID?: () => string;
  getRandomValues?: (bytes: Uint8Array) => Uint8Array;
}

function randomKey() {
  const source = (globalThis as unknown as { crypto?: CryptoSource }).crypto;
  if (source && typeof source.randomUUID === "function")
    return "ui-" + source.randomUUID();
  const bytes = new Uint8Array(16);
  if (source && typeof source.getRandomValues === "function")
    source.getRandomValues(bytes);
  else
    for (let i = 0; i < bytes.length; i++)
      bytes[i] = Math.floor(Math.random() * 256);
  return (
    "ui-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
  );
}

function stableStringify(value: unknown): string | undefined {
  if (Array.isArray(value))
    return "[" + value.map(stableStringify).join(",") + "]";
  if (!isRecord(value)) return JSON.stringify(value);
  return (
    "{" +
    Object.keys(value)
      .sort()
      .map((key) => JSON.stringify(key) + ":" + stableStringify(value[key]))
      .join(",") +
    "}"
  );
}

export function createController(
  bridge: McpBridgePort,
  surface: WidgetSurface,
  makeRegistry: (actions: ViewActions) => ViewRegistry,
) {
  let state: Snapshot = { data: null, toolName: "", carId: null };
  let history: Snapshot[] = [];
  const keys = new Map<string, string>();

  function render(data: unknown) {
    state = { ...state, data };
    surface.clearView();
    surface.setToast("");
    if (history.length) {
      surface.showBack(() => {
        const previous = history.pop();
        if (!previous) return;
        state = previous;
        surface.setCar(state.carId);
        render(state.data);
      });
    }
    registry.render(data, state.toolName);
  }

  async function load(
    tool: string,
    args: ToolArguments,
    trigger: ActionTrigger | undefined,
    navigate: boolean,
  ) {
    surface.setToast("");
    trigger?.setDisabled(true);
    try {
      const data = await bridge.callTool(tool, args);
      if (navigate) {
        history.push(state);
        state = { ...state, toolName: tool };
      }
      render(data);
    } catch (error) {
      surface.setToast(
        errorMessage(error, "Не удалось загрузить данные."),
        "error",
      );
      trigger?.setDisabled(false);
    }
  }

  const registry = makeRegistry({
    get carId() {
      return state.carId;
    },
    get toolName() {
      return state.toolName;
    },
    callTool: (tool, args) => bridge.callTool(tool, args),
    openTool: (tool, args, trigger) => load(tool, args, trigger, true),
    reloadWith: (tool, args, trigger) => load(tool, args, trigger, false),
    setToast: (text, kind) => surface.setToast(text, kind),
    async write(tool, args, keyPart) {
      const mapKey = tool + "|" + stableStringify(keyPart);
      let key = keys.get(mapKey);
      if (!key) {
        key = randomKey();
        keys.set(mapKey, key);
      }
      const data = await bridge.callTool(tool, {
        ...args,
        idempotencyKey: key,
      });
      state = { ...state, data };
      return data as WriteReceipt;
    },
  });

  function onEvent(event: HostEvent) {
    switch (event.kind) {
      case "theme":
        surface.setTheme(event.mode);
        break;
      case "tool-name":
        state = { ...state, toolName: event.name };
        break;
      case "reset-navigation":
        history = [];
        break;
      case "input":
        if (event.resetNavigation) history = [];
        state = {
          ...state,
          toolName:
            typeof event.name === "string" ? event.name : state.toolName,
          carId: readCarId(event.args),
        };
        surface.setCar(state.carId);
        break;
      case "result":
        history = [];
        render(event.data);
        break;
      case "error":
        history = [];
        surface.clearView();
        registry.hostError(event.text, state.toolName);
        state = { ...state, data: null };
        break;
    }
  }

  return { start: () => bridge.start(onEvent) };
}
