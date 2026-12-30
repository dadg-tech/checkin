import { errorMessage } from "../domain/format";
import { t } from "../domain/locale";
import type { WriteTool } from "../domain/ports";
import type { WriteOptions } from "../domain/types";
import { button, clear, el, summaryRows } from "../infrastructure/dom";

const reviewForms = new WeakMap<HTMLElement, HTMLFormElement>();
type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement;

function isAccessError(message: string) {
  return /\b(?:READ_ONLY|forbidden|access denied|permission denied|insufficient permissions?|only the garage owner|family editors can only)\b|нет (?:прав|доступа)|недостаточно прав|доступ (?:запрещён|запрещен|отклонён)|отказано в доступе|только для чтения/i.test(message);
}

export function setupReview(
  form: HTMLFormElement,
  panel: HTMLElement,
  label: string,
  preview: (review: HTMLElement, feedback: HTMLElement) => void,
  opener?: HTMLButtonElement,
) {
  const feedback = el("div", "", form);
  feedback.setAttribute("role", "status");
  const review = el("div", "", panel);
  reviewForms.set(review, form);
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
  button(t("Отменить изменения", "Discard changes"), actions, () => {
    clear(panel);
    opener?.focus();
  }, "ghost");
  if (opener) {
    const heading = form.querySelector("h3");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }
  function resetReview() {
    if (form.hasAttribute("aria-busy")) return;
    clear(review);
    clear(feedback);
  }
  form.addEventListener("input", resetReview);
  form.addEventListener("change", resetReview);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (form.hasAttribute("aria-busy")) return;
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
  const form = reviewForms.get(parent);
  const card = el("div", "", parent, "card confirm");
  el("h3", opts.title || t("Подтвердите действие", "Confirm action"), card);
  if (opts.intro) el("p", opts.intro, card);
  if (opts.summary?.length) summaryRows(card, opts.summary);
  if (opts.note) el("p", opts.note, card, "muted");
  const actions = el("div", "", card, "actions");
  const cancel = button(
    form ? t("Вернуться к правке", "Back to editing") : t("Отмена", "Cancel"),
    actions,
    () => {
      clear(parent);
      if (opts.onCancel) opts.onCancel();
      form?.querySelector<Control>("input:enabled, select:enabled, textarea:enabled")?.focus();
    },
    "ghost",
  );
  const confirm = button(
    opts.confirmLabel || t("Подтвердить", "Confirm"),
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
    const controls = Array.from(form?.querySelectorAll<Control>("input:enabled, select:enabled, textarea:enabled, button:enabled") ?? []);
    const triggers = form?.parentElement?.previousElementSibling;
    if (triggers?.matches(".actions")) controls.push(...triggers.querySelectorAll<HTMLButtonElement>("button:enabled"));
    form?.setAttribute("aria-busy", "true");
    for (const control of controls) control.disabled = true;
    confirm.disabled = true;
    cancel.disabled = true;
    card.setAttribute("aria-busy", "true");
    clear(live);
    el("p", t("Отправляем…", "Sending…"), live, "muted");
    try {
      const data = await write(opts.tool, opts.args, opts.keyPart);
      clear(card);
      const heading = el("h3", opts.successTitle || t("Готово", "Done"), card);
      heading.tabIndex = -1;
      const message = opts.successText ? opts.successText(data) : t("Сохранено.", "Saved.");
      el("p", message, card, "ok");
      const id = Number(data?.id);
      if (Number.isInteger(id) && id > 0)
        el("p", t("ID записи: ", "Record ID: ") + id, card, "muted");
      if (data && typeof data.created === "boolean")
        el(
          "p",
          data.created
            ? t("Запись применена.", "Changes applied.")
            : t("Повтор выполнен безопасно: запись уже была обработана ранее.", "This record was already processed. No duplicate was created."),
          card,
          "muted",
        );
      if (data && data.replayed === true)
        el(
          "p",
          t("Повтор выполнен безопасно: показан прежний результат.", "This action was already processed. Showing the previous result."),
          card,
          "muted",
        );
      if (opts.onDone) opts.onDone(data, card);
      if (document.activeElement === document.body) heading.focus();
    } catch (err) {
      const message = errorMessage(err, t("Не удалось выполнить действие.", "Could not complete the action."));
      const denied = isAccessError(message);
      cancel.disabled = false;
      if (denied) {
        confirm.remove();
        cancel.textContent = t("Вернуться", "Back");
      } else {
        confirm.disabled = false;
        confirm.textContent = t("Повторить", "Retry");
      }
      clear(live);
      const p = el(
        "p",
        denied ? t("Нет прав на запись. Проверьте доступ к машине и разрешения подключения.", "You cannot edit this car. Check your access and connection permissions.") : message,
        live,
        "error",
      );
      p.setAttribute("role", "alert");
      if (document.activeElement === document.body) (denied ? cancel : confirm).focus();
    } finally {
      pending = false;
      card.removeAttribute("aria-busy");
      form?.removeAttribute("aria-busy");
      for (const control of controls) control.disabled = false;
    }
  }
  confirm.focus();
  return card;
}
