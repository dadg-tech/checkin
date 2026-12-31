import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { Popover } from "../ui/Popover.tsx";
import { SheetHost } from "../ui/SheetHost.ts";
import { useWorkspaceFeatures, useWorkspaceNavigationContext, useWorkspaceSession } from "./context.ts";
import { ServicePlanSheet } from "./ServicePlan.tsx";
import { ServiceTools } from "./ServiceTools.tsx";
import { ServiceWorkSheet } from "./ServiceWork.tsx";
import { Glyph } from "./ui.tsx";
import "./Service.css";

function ServicePopover({ opener, onClose, choose }: { opener: string; onClose: () => void; choose: (kind: "plan" | "work" | "tools") => void }) {
  const host = useContext(SheetHost);
  const first = useRef<HTMLButtonElement>(null);
  const viewport = host?.viewport;
  const register = host?.registerOpenSheet;
  const { platform } = useWorkspaceSession();
  const wide = platform !== "mobile";
  const workHint = !wide ? t("Service.alreadyDone") : undefined;
  const planHint = !wide ? t("Service.stillToDo") : undefined;
  useLayoutEffect(() => register?.(), [register]);
  const close = useRef(onClose);
  useLayoutEffect(() => { close.current = onClose; }, [onClose]);
  useEffect(() => syncTelegramBackButton(true, () => close.current(), 1), []);

  if (!viewport) return null;
  const anchor = () => viewport.querySelector<HTMLElement>(opener);
  return <Popover className="overlay-panel service-menu" layerClassName="service-menu-layer"
      container={viewport} anchor={anchor} above={!wide && !anchor()?.hasAttribute("data-plan-add")}
      onDismiss={onClose} initialFocus={first} finalFocus={false} data-open="true" aria-label={t("Service.serviceEntry")}
      onKeyDown={event => {
        if (["Tab", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const buttons = event.currentTarget.querySelectorAll("button");
          if (!buttons?.length) return;
          const current = Array.from(buttons).findIndex(button => button === document.activeElement);
          const direction = event.key === "ArrowUp" || event.shiftKey ? -1 : 1;
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
            : (current + direction + buttons.length) % buttons.length;
          buttons[next]?.focus({ preventScroll: true });
          buttons[next]?.scrollIntoView({ block: next === 0 ? "start" : "nearest" });
          if (next === 0) event.currentTarget.scrollTop = 0;
        }
      }}>
      <button type="button" ref={first} data-action="add-service" aria-label={t("Service.recordWork")} aria-description={workHint} onClick={() => { choose("work"); }}>
        <Glyph name="work-record" /><span>{t("Service.recordWork")}{workHint && <small>{workHint}</small>}</span>
      </button>
      <button type="button" data-action="add-plan" aria-label={t("Service.addTask")} aria-description={planHint} onClick={() => { choose("plan"); }}>
        <Glyph name="calendar" /><span>{t("Service.addTask")}{planHint && <small>{planHint}</small>}</span>
      </button>
      {!wide && <button type="button" onClick={() => {
        choose("tools");
      }}>
        <Glyph name="sliders" />{t("Service.serviceTools")}
      </button>}
  </Popover>;
}

export function ServiceMenu({ onClose, opener = "[data-service-pencil]" }: { opener?: string; onClose: () => void }) {
  const { notify, selectServiceTab } = useWorkspaceNavigationContext();
  const { goalActivation } = useWorkspaceFeatures();
  const { canWriteNonFuel } = useGarageAccess();
  const [action, setAction] = useState<"plan" | "work" | "tools">();
  const host = useContext(SheetHost);
  function close() {
    onClose();
    requestAnimationFrame(() => host?.viewport?.querySelector<HTMLElement>(opener)?.focus({ preventScroll: true }));
  }
  function saved(message: string) {
    close();
    selectServiceTab(action === "plan" ? "plan" : "history");
    notify(message);
  }
  if (!canWriteNonFuel) return <ServiceTools onClose={close} />;
  if (action === "plan") return <ServicePlanSheet defaultUnknownHistory={goalActivation.state.unknownHistory} onClose={close} onSaved={saved} />;
  if (action === "tools") return <ServiceTools onClose={close} />;
  if (action === "work") return <ServiceWorkSheet onClose={close} onSaved={saved} />;
  return <ServicePopover opener={opener} onClose={close} choose={setAction} />;
}
