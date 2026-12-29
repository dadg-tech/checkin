import type { McpBridgePort } from "../domain/ports";
import { isRecord } from "../domain/types";
import type {
  HostContext,
  HostEvent,
  LegacyHost,
  RpcMessage,
  ToolArguments,
} from "../domain/types";

interface PendingCall {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function parseContentText(result: unknown): string {
  if (!isRecord(result) || !Array.isArray(result.content)) return "";
  for (const item of result.content) {
    if (isRecord(item) && item.type === "text" && typeof item.text === "string")
      return item.text;
  }
  return "";
}

function resultData(result: unknown): unknown {
  if (result == null) return {};
  if (!isRecord(result)) return result;
  const data = result.structuredContent;
  if (data != null) {
    const meta = isRecord(result._meta) ? result._meta : undefined;
    const previews =
      meta && isRecord(meta.attachmentPreviews)
        ? meta.attachmentPreviews
        : undefined;
    if (previews && isRecord(data) && Array.isArray(data.items)) {
      return {
        ...data,
        items: data.items.map((item: unknown) =>
          isRecord(item)
            ? { ...item, previewUrl: previews[String(item.id)] }
            : item,
        ),
      };
    }
    return data;
  }
  const text = parseContentText(result);
  if (text) {
    try {
      return JSON.parse(text);
    } catch {
      return { text };
    }
  }
  if (Array.isArray(result.content)) return {};
  return result;
}

function unwrapResult(value: unknown): unknown {
  if (isRecord(value) && value.isError)
    throw new Error(parseContentText(value) || "Инструмент вернул ошибку.");
  return resultData(value);
}

function legacyHost(): LegacyHost | undefined {
  return (window as Window & { openai?: LegacyHost }).openai;
}

export function createMcpBridge(main: HTMLElement): McpBridgePort {
  let origin = "*";
  let ready = false;
  let nextId = 2;
  const pendingCalls = new Map<number, PendingCall>();

  function send(method: string, params: object, id?: number) {
    parent.postMessage({ jsonrpc: "2.0", method, params, id }, origin);
  }

  function sendRequest(method: string, params: object): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pendingCalls.delete(id);
        reject(
          new Error("Хост не ответил на вызов инструмента. Повторите попытку."),
        );
      }, 30000);
      pendingCalls.set(id, { resolve, reject, timer });
      send(method, params, id);
    });
  }

  async function callTool(name: string, args: ToolArguments) {
    if (ready && parent !== window) {
      return unwrapResult(
        await sendRequest("tools/call", { name, arguments: args }),
      );
    }
    const host = legacyHost();
    if (typeof host?.callTool === "function") {
      const raw = await host.callTool(name, args);
      return unwrapResult(
        raw?.result && !raw.structuredContent ? raw.result : raw,
      );
    }
    throw new Error(
      "Этот клиент не поддерживает вызов инструментов из приложения.",
    );
  }

  function start(emit: (event: HostEvent) => void) {
    let legacyInput: unknown;
    let legacyOutput: unknown;

    function theme(value: unknown) {
      const ctx = value as HostContext | null | undefined;
      const mode = ctx?.theme || ctx?.colorScheme || ctx?.hostContext?.theme;
      if (mode === "light" || mode === "dark") emit({ kind: "theme", mode });
    }

    function legacy() {
      const host = legacyHost();
      theme(host);
      const inputChanged = host?.toolInput !== legacyInput;
      if (inputChanged) {
        legacyInput = host?.toolInput;
        emit({
          kind: "input",
          args: legacyInput,
          name: "",
          resetNavigation: false,
        });
      }
      if (
        host?.toolOutput !== legacyOutput ||
        (inputChanged && host?.toolOutput !== undefined)
      ) {
        legacyOutput = host?.toolOutput;
        if (legacyOutput !== undefined) {
          const data =
            legacyOutput === null
              ? {}
              : resultData({
                  structuredContent: legacyOutput,
                  _meta: host?.toolResponseMetadata,
                });
          emit({ kind: "result", data });
        } else {
          emit({ kind: "reset-navigation" });
        }
      }
    }

    window.addEventListener("openai:set_globals", legacy);
    window.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (
        event.source !== parent ||
        event.source === window ||
        (origin !== "*" && origin !== event.origin)
      )
        return;
      if (!isRecord(event.data) || event.data.jsonrpc !== "2.0") return;
      const msg = event.data as unknown as RpcMessage;
      if (msg.id === 1 && msg.result && !ready) {
        if (event.origin !== "null") origin = event.origin;
        ready = true;
        const result = isRecord(msg.result) ? msg.result : {};
        theme(result.hostContext || msg.result);
        if (isRecord(result.toolInfo) && result.toolInfo.name) {
          emit({ kind: "tool-name", name: String(result.toolInfo.name) });
        }
        send("ui/notifications/initialized", {});
        let lastHeight = -1;
        let resizeFrame = 0;
        new ResizeObserver(() => {
          if (resizeFrame) return;
          resizeFrame = requestAnimationFrame(() => {
            resizeFrame = 0;
            const height = Math.max(
              main.offsetHeight,
              document.documentElement.scrollHeight,
            );
            if (height === lastHeight) return;
            lastHeight = height;
            send("ui/notifications/size-changed", { height });
          });
        }).observe(main);
      }
      if (msg.method === undefined) {
        if (msg.id === undefined || msg.id === 1) return;
        const pending = pendingCalls.get(msg.id);
        if (!pending) return;
        pendingCalls.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.error)
          pending.reject(new Error(msg.error.message || "Ошибка хоста."));
        else pending.resolve(msg.result);
        return;
      }
      const params =
        msg.params && typeof msg.params === "object" ? msg.params : {};
      if (msg.method === "ui/notifications/host-context-changed") {
        const hostContext = isRecord(params) ? params.hostContext : undefined;
        theme(hostContext || msg.params);
      }
      if (
        msg.method === "ui/notifications/tool-input" ||
        msg.method === "ui/notifications/tool-input-partial"
      ) {
        const record = isRecord(params) ? params : {};
        const args =
          typeof record.arguments === "object" && record.arguments
            ? record.arguments
            : typeof record.input === "object" && record.input
              ? record.input
              : params;
        const name =
          record.name ||
          record.toolName ||
          (isRecord(record.toolInfo) && record.toolInfo.name) ||
          "";
        emit({ kind: "input", args, name, resetNavigation: true });
      }
      if (msg.method === "ui/notifications/tool-result") {
        if (isRecord(params) && params.isError)
          emit({ kind: "error", text: parseContentText(params) });
        else emit({ kind: "result", data: resultData(params) });
      }
    });

    legacy();
    if (parent !== window) {
      send(
        "ui/initialize",
        {
          protocolVersion: "2026-01-26",
          appInfo: { name: "Check-in", version: "1.0.0" },
          appCapabilities: {},
        },
        1,
      );
    }
  }

  return { start, callTool };
}
