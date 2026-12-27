import { createController } from "./application/controller";
import { createMcpBridge } from "./infrastructure/mcp-bridge";
import { createWidgetSurface, createWidgetViews } from "./presentation/widget";

const main = document.querySelector("main");
const root = document.getElementById("view");
const toast = document.getElementById("toast");
const carChip = document.getElementById("car-chip");

if (!main || !root || !toast || !carChip)
  throw new Error("Missing MCP widget shell");

createController(
  createMcpBridge(main),
  createWidgetSurface(root, toast, carChip),
  (actions) => createWidgetViews(root, actions),
).start();
