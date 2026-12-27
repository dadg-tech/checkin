import { errorMessage } from "../domain/format";
import type { WriteTool } from "../domain/ports";
import type { WriteOptions } from "../domain/types";
import { button, clear, el, summaryRows } from "../infrastructure/dom";

export function setupReview(
  form: HTMLFormElement,
  panel: HTMLElement,
  label: string,
  preview: (review: HTMLElement, feedback: HTMLElement) => void,
) {
  const feedback = el("div", "", form);
  feedback.setAttribute("role", "status");
  const review = el("div", "", panel);
  const actions = el("div", "", form, "actions");
  button(
    label,
    actions,
    () =>
      form.dispatchEvent(
        new Event("submit", { cancelable: true, bubbles: true }),
      ),
    "primary",
  );
  button("Отмена", actions, () => clear(panel), "ghost");
  function resetReview() {
    clear(review);
    clear(feedback);
  }
  form.addEventListener("input", resetReview);
  form.addEventListener("change", resetReview);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    resetReview();
    preview(review, feedback);
  });
}

export function confirmWrite(
  write: WriteTool,
  parent: HTMLElement,
  opts: WriteOptions<HTMLElement>,
) {
  clear(parent);
  const card = el("div", "", parent, "card confirm");
  el("h3", opts.title || "Подтвердите действие", card);
  if (opts.intro) el("p", opts.intro, card);
  if (opts.summary?.length) summaryRows(card, opts.summary);
  if (opts.note) el("p", opts.note, card, "muted");
  const actions = el("div", "", card, "actions");
  const cancel = button(
    "Отмена",
    actions,
    () => {
      clear(parent);
      if (opts.onCancel) opts.onCancel();
    },
    "ghost",
  );
  const confirm = button(
    opts.confirmLabel || "Подтвердить",
    actions,
    run,
    opts.danger ? "danger" : "primary",
  );
  const live = el("div", "", card, "feedback");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  let pending = false;
  async function run() {
    if (pending) return;
    pending = true;
    confirm.disabled = true;
    cancel.disabled = true;
    card.setAttribute("aria-busy", "true");
    clear(live);
    el("p", "Отправляем…", live, "muted");
    try {
      const data = await write(opts.tool, opts.args, opts.keyPart);
      pending = false;
      card.removeAttribute("aria-busy");
      clear(card);
      el("h3", opts.successTitle || "Готово", card);
      const message = opts.successText ? opts.successText(data) : "Сохранено.";
      el("p", message, card, "ok");
      const id = Number(data?.id);
      if (Number.isInteger(id) && id > 0)
        el("p", "ID записи: " + id, card, "muted");
      if (data && typeof data.created === "boolean")
        el(
          "p",
          data.created
            ? "Запись применена."
            : "Повтор выполнен безопасно: запись уже была обработана ранее.",
          card,
          "muted",
        );
      if (data && data.replayed === true)
        el(
          "p",
          "Повтор выполнен безопасно: показан прежний результат.",
          card,
          "muted",
        );
      if (opts.onDone) opts.onDone(data, card);
    } catch (err) {
      pending = false;
      card.removeAttribute("aria-busy");
      confirm.disabled = false;
      cancel.disabled = false;
      confirm.textContent = "Повторить";
      clear(live);
      const p = el(
        "p",
        errorMessage(err, "Не удалось выполнить действие."),
        live,
        "error",
      );
      p.setAttribute("role", "alert");
    }
  }
  confirm.focus();
  return card;
}
