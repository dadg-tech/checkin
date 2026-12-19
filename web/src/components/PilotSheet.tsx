import { useState } from "react";
import type { CarIssue, CarResponse, MaintenanceItem, PilotBoard, PilotRequest } from "@shared/types";
import { usePilotActions } from "../lib/queries.ts";
import { isActive } from "../lib/pilot.ts";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { PilotRequestCard } from "./PilotRequestCard.tsx";
import { PilotForm } from "./PilotForm.tsx";
import "./PilotSheet.css";

interface Props {
  board: PilotBoard;
  car: CarResponse;
  items: MaintenanceItem[];
  issues: CarIssue[];
  source?: { kind: "maintenance" | "issue"; id: number };
  isOffline: boolean;
  stale: boolean;
  onClose: () => void;
  onNotify: (message: string) => void;
}

export default function PilotSheet({ board, car, items, issues, source, isOffline, stale, onClose, onNotify }: Props) {
  const { create, action, refresh } = usePilotActions();
  const active = board.requests.filter(isActive);
  const history = board.requests.filter((r) => !isActive(r));
  const existing = source && active.find((r) => r.kind === source.kind && r.sourceId === source.id);
  const [draft, setDraft] = useState<boolean>(() => Boolean(source ? !existing : !board.requests.length));
  const [first, setFirst] = useState(existing?.id);
  const [showHistory, setShowHistory] = useState(false);
  const [notice, setNotice] = useState<{ id: number; state: PilotRequest["state"]; text: string }>();
  const current = board.requests.find(r => r.id === notice?.id);
  const message = notice && current?.state === notice.state && !current.revision ? notice.text : "";
  const latest = board.requests.find(r => r.id === first) ?? board.requests[0];
  const cancelledByPartner = latest?.state === "cancelled" && latest.booking && latest.offers.find(offer =>
    latest.declined?.includes(offer.partner.id) && (latest.booking?.offerId === offer.id ||
      latest.booking?.purchases?.some(purchase => purchase.offerId === offer.id)));
  const busy = create.isPending || action.isPending;
  const canCreate = board.partners.some((p) => p.kind !== "shop");

  function card(request: PilotRequest) {
    return (
      <PilotRequestCard
        key={request.id}
        request={request}
        partners={board.partners}
        disabled={busy || isOffline}
        odometerKm={car.odometerKm}
        onNotify={onNotify}
        onAction={async (command, body) => {
          setNotice(undefined);
          const result = await action.mutateAsync([request.id, command, body]);
          const text = {
            book: "Время забронировано в пилоте",
            agree: "Новые условия согласованы",
            cancel: "Заявка отменена",
            reject: "Наряд вернули исполнителю",
            confirm: "Визит сохранён в истории обслуживания",
          }[command];
          setNotice({ id: result.id, state: result.state, text });
          if (command === "confirm") setShowHistory(true);
        }}
      />
    );
  }

  return (
    <DraggableSheet
      key={draft ? "new" : "list"}
      open formLayout focusOnOpen dismissDisabled={busy} onClose={onClose}
      title={draft ? "Заявка" : "Мои заявки"}
      leftAction={<button type="button" className="sheet-nav-btn left" disabled={busy} onClick={onClose}>Закрыть</button>}
      rightAction={draft ? board.requests.length > 0 && (
        <button type="button" className="sheet-nav-btn right" disabled={busy} onClick={() => setDraft(false)}>К заявкам</button>
      ) : <button type="button" className="sheet-nav-btn right" disabled={busy || isOffline} onClick={refresh}>Обновить</button>}
    >
      {isOffline ? <p role="status">Без сети заявки доступны только для чтения.</p> : stale ? (
        <div className="sheet-error-box" role="alert">Не удалось обновить предложения. <button type="button" className="section-action" onClick={refresh}>Повторить</button></div>
      ) : null}
      {draft && canCreate ? (
        <PilotForm
          board={board}
          car={car}
          items={items.filter((item) => item.kind === "service")}
          issues={issues.filter((issue) => issue.status === "open")}
          initial={source}
          isOffline={isOffline}
          create={create}
          onCreated={(request) => {
            setFirst(request.id);
            setNotice({ id: request.id, state: "open", text: "Заявка отправлена. Предложения появятся здесь." });
            setDraft(false);
          }}
        />
      ) : (
        <>
          {cancelledByPartner ? (
            <p className="pilot-status" role="status">Запись №{latest.id} отменена. Отказ партнёра · {cancelledByPartner.partner.name}</p>
          ) : message ? <p className="pilot-status" role="status">{message}</p> : null}
          {canCreate ? <button type="button" className="sheet-primary-btn" disabled={busy || isOffline} onClick={() => {
            create.reset();
            setNotice(undefined);
            setDraft(true);
          }}>Новая заявка</button> : <p className="maintenance-note">Партнёры пока не принимают новые заявки. <button type="button" className="section-action" disabled={isOffline || busy} onClick={refresh}>Проверить ещё раз</button></p>}
          {active.sort((a, b) => Number(b.id === first) - Number(a.id === first)).map(card)}
          {history.length ? (
            <>
              <button type="button" className="maintenance-action" aria-expanded={showHistory} onClick={() => setShowHistory(!showHistory)}>
                {showHistory ? "Скрыть историю" : `История заявок · ${history.length}`}
              </button>
              {showHistory && history.map(card)}
            </>
          ) : null}
        </>
      )}
    </DraggableSheet>
  );
}
