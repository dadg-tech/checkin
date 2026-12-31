import type { HostEvent, ToolArguments, WriteReceipt } from "./types";

export interface McpBridgePort {
  start(onEvent: (event: HostEvent) => void): void;
  callTool(name: string, args: ToolArguments): Promise<unknown>;
}

export type WriteTool = (
  tool: string,
  args: ToolArguments,
  keyPart: ToolArguments,
) => Promise<WriteReceipt>;

export interface ActionTrigger {
  setDisabled(disabled: boolean): void;
  focus(): void;
}

export interface ViewContext<TRoot = unknown> {
  readonly root: TRoot;
  readonly carId: number | null;
  readonly toolName: string;
  readonly callTool: McpBridgePort["callTool"];
  readonly write: WriteTool;
  openTool(
    tool: string,
    args: ToolArguments,
    trigger?: ActionTrigger,
  ): Promise<void>;
  reloadWith(
    tool: string,
    args: ToolArguments,
    trigger?: ActionTrigger,
  ): Promise<void>;
  setToast(text: string, kind?: string): void;
}

export type ViewActions = Omit<ViewContext, "root">;

export interface WidgetSurface {
  isEditing(): boolean;
  setLanguage(language: import("./locale").WidgetLanguage): void;
  setTheme(mode: "light" | "dark"): void;
  setCar(carId: number | null): void;
  setToast(text: string, kind?: string): void;
  clearView(): void;
  focusHeading(): void;
  rememberView(): () => boolean;
  showBack(onBack: () => void): void;
}
