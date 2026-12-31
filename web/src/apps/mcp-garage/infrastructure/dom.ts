import { safeAttachmentUrl } from "../domain/format";
import { t } from "../domain/locale";
import type { ActionTrigger } from "../domain/ports";
import type { BarItem, InputOptions, SummaryRow } from "../domain/types";

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  value: unknown = "",
  parent?: ParentNode | null,
  cls = "",
) {
  const node = document.createElement(tag);
  if (value !== "" && value != null) node.textContent = String(value);
  if (cls) node.className = cls;
  if (parent) parent.append(node);
  return node;
}

export function button(
  label: string,
  parent: ParentNode,
  onClick: (trigger: HTMLButtonElement) => unknown,
  cls = "",
) {
  const node = el("button", label, parent, cls);
  node.type = "button";
  node.onclick = () => onClick(node);
  return node;
}

export function actionTrigger(button: HTMLButtonElement): ActionTrigger {
  return {
    focus() {
      button.focus();
    },
    setDisabled(disabled) {
      button.disabled = disabled;
    },
  };
}

export function clear(node: ParentNode) {
  node.replaceChildren();
  return node;
}

export function field(
  parent: ParentNode,
  labelText: string,
  control: HTMLElement,
  hint?: string,
  wide = false,
) {
  const wrap = el("label", "", parent, "field" + (wide ? " wide" : ""));
  el("span", labelText, wrap, "field-label");
  wrap.append(control);
  if (hint) el("small", hint, wrap, "hint");
  return wrap;
}

export function textInput(value: unknown, opts: InputOptions = {}) {
  const input = document.createElement("input");
  input.type = opts.type || "text";
  input.value = value == null ? "" : String(value);
  input.autocomplete = "off";
  if (opts.inputmode) input.inputMode = opts.inputmode;
  if (opts.min != null) input.min = String(opts.min);
  if (opts.max != null) input.max = String(opts.max);
  if (opts.step != null) input.step = String(opts.step);
  if (opts.placeholder) input.placeholder = opts.placeholder;
  if (opts.maxLength) input.maxLength = opts.maxLength;
  return input;
}

export function textArea(value: unknown) {
  const input = document.createElement("textarea");
  input.rows = 2;
  input.maxLength = 500;
  input.value = value == null ? "" : String(value);
  return input;
}

export function selectInput(
  options: readonly (readonly [string, string])[],
  value: unknown,
) {
  const select = document.createElement("select");
  const list = options.map(([v, l]) => [String(v), String(l)] as const);
  const current = value == null ? "" : String(value);
  if (current !== "" && !list.some(([v]) => v === current))
    list.push([current, current]);
  for (const [v, l] of list) {
    const option = document.createElement("option");
    option.value = v;
    option.textContent = l;
    select.append(option);
  }
  select.value = current;
  return select;
}

export function badge(text: unknown, parent: ParentNode, kind = "") {
  return el("span", text, parent, "badge" + (kind ? " " + kind : ""));
}

export function kvList(parent: ParentNode) {
  const dl = el("dl", "", parent, "kv");
  return function add(label: unknown, value: unknown) {
    if (value === "" || value == null) return;
    const row = el("div", "", dl, "kv-row");
    el("dt", label, row);
    el("dd", value, row);
  };
}

export function summaryRows(parent: ParentNode, rows: readonly SummaryRow[]) {
  const dl = el("dl", "", parent, "summary-list");
  for (const row of rows) {
    const item = el("div", "", dl, "summary-row");
    el("dt", row.label, item);
    el("dd", row.value, item);
  }
}

export function bars(
  parent: ParentNode,
  items: readonly BarItem[],
  max = Math.max(1, ...items.map((x) => Number(x.value) || 0)),
) {
  const box = el("div", "", parent, "bars");
  for (const item of items) {
    const row = el("div", "", box, "bar-row");
    const head = el("div", "", row, "bar-label");
    const name = el("span", item.label, head);
    name.textContent = item.label;
    el("span", item.text, head);
    const track = el("div", "", row, "bar-track");
    const fill = el("div", "", track, "bar-fill");
    const pct = Math.max(
      0,
      Math.min(100, ((Number(item.value) || 0) / max) * 100),
    );
    fill.style.width = pct.toFixed(1) + "%";
    fill.setAttribute("aria-hidden", "true");
  }
  return box;
}

function row(
  title: unknown,
  subtitle: unknown,
  body: unknown,
  parent: ParentNode,
) {
  const box = el("details", "", parent),
    summary = el("summary", title, box);
  el("span", subtitle, summary);
  el("p", body || t("Дополнительных сведений нет", "No additional details"), box);
  return { box, summary, bodyHost: el("div", "", box) };
}

function tabs(
  options: readonly string[],
  render: (key: string, content: HTMLDivElement) => void,
  parent: ParentNode,
) {
  const bar = el("nav", "", parent),
    content = el("div");
  function select(button: HTMLButtonElement, key: string) {
    for (const item of bar.children)
      item.setAttribute("aria-pressed", String(button === item));
    content.replaceChildren();
    render(key, content);
  }
  for (const key of options) {
    const b = el("button", key, bar);
    b.type = "button";
    b.onclick = () => select(b, key);
  }
  parent.append(content);
  bar.querySelector("button")?.click();
}

export function viewElements(root: HTMLElement) {
  return {
    el: <K extends keyof HTMLElementTagNameMap>(
      tag: K,
      value?: unknown,
      parent: ParentNode | null = root,
      cls?: string,
    ) => el(tag, value, parent, cls),
    row: (
      title: unknown,
      subtitle: unknown,
      body: unknown,
      parent: ParentNode = root,
    ) => row(title, subtitle, body, parent),
    tabs: (
      options: readonly string[],
      render: (key: string, content: HTMLDivElement) => void,
      parent: ParentNode = root,
    ) => tabs(options, render, parent),
  };
}

export function attachmentPreviewUrl(value: unknown) {
  return safeAttachmentUrl(
    value,
    document.documentElement.dataset.attachmentPreview,
  );
}

