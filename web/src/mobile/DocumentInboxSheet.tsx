import { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CarNote, MobileRecords } from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { locale, t } from "../lib/i18n.ts";
import { queryKeys, useMobileRecordsQuery } from "../lib/queries.ts";
import { useMobile } from "./context.ts";
import { GlassButton } from "../ui/GlassSurface.tsx";
import { Glyph, MobileSheet } from "./ui.tsx";
import { useInboundDraftReview } from "./useInboundDraftReview.ts";

const DocumentInbox = lazy(() => import("./DocumentInbox.tsx"));
const timestamp = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function CarNoteBody({ note }: { note: CarNote }) {
  const { api } = useCarScope();
  return <div>{note.text && <p className="compose-details home-note-text whitespace-pre-wrap wrap-anywhere">{note.text}</p>}{note.fileName && (
      note.mimeType.startsWith("image/") ? <figure className="operation-receipt">
        <a className="block" href={api.noteFileUrl(note.id) + "?download=1"} download={note.fileName}>
          <img className="aspect-square max-h-[60svh] object-contain" loading="lazy" src={api.noteFileUrl(note.id)} alt={note.fileName} />
        </a>
      </figure> :
      <a className="compose-document" href={api.noteFileUrl(note.id)} download={note.fileName}>{t("Home.download")} · {note.fileName}</a>
    )}</div>;
}

function noteTitle(note: CarNote) {
  return note.kind === "issue" ? t("Home.issue2") : t("Home.note");
}

export function CarNoteSheet({ note, onClose }: { note: CarNote; onClose: () => void }) {
  return <MobileSheet title={noteTitle(note)} sub={timestamp.format(new Date(note.createdAt))} onClose={onClose}>
    <CarNoteBody note={note} />
  </MobileSheet>;
}

export function DocumentInboxSheet({ open, close, warrantyId }: {
  open: boolean; close: () => void; warrantyId?: string;
}) {
  const { isOnline, isArchived, selectedCar } = useMobile();
  const { manageCar } = useGarageAccess();
  const { carId, api, key } = useCarScope();
  const client = useQueryClient();
  const records = useMobileRecordsQuery({ enabled: open, staleTime: 30_000 });
  const owner = selectedCar.accessRole === "owner";
  const [note, setNote] = useState<CarNote | null>(null);
  const noteContent = useRef<HTMLDivElement>(null);
  const inboxOrigin = useRef<{ trigger: HTMLButtonElement; scroller: HTMLElement | null; scrollTop: number } | null>(null);
  useLayoutEffect(() => {
    const origin = inboxOrigin.current;
    if (!open) {
      inboxOrigin.current = null;
      setNote(null);
    } else if (note) {
      origin?.scroller?.scrollTo(0, 0);
      noteContent.current?.focus({ preventScroll: true });
    } else if (origin) {
      inboxOrigin.current = null;
      origin.scroller?.scrollTo(0, origin.scrollTop);
      origin.trigger.focus({ preventScroll: true });
    }
  }, [open, note]);

  function openNote(next: CarNote, trigger: HTMLButtonElement) {
    const scroller = trigger.closest<HTMLElement>(".panel-body, .sheet-body");
    inboxOrigin.current = { trigger, scroller, scrollTop: scroller?.scrollTop ?? 0 };
    setNote(next);
  }
  const inbound = useInboundDraftReview(carId, open && isOnline && owner, owner && isOnline && manageCar && !isArchived);
  const mark = useMutation({
    mutationFn: (keys: string[]) => api.markEventsRead(keys),
    onSuccess: async (_, keys) => {
      const queryKey = key(queryKeys.mobileRecords);
      await client.cancelQueries({ queryKey });
      client.setQueryData<MobileRecords>(queryKey, current => current && ({
        ...current, readEvents: [...new Set([...current.readEvents, ...keys])],
      }));
      void client.invalidateQueries({ queryKey });
    },
  });
  if (!open) return null;
  const loading = <p className="mobile-empty" role="status">{t("Events.loading")}</p>;
  const back = () => setNote(null);
  return <MobileSheet title={note ? noteTitle(note) : t("Documents.inbox")}
    sub={note ? timestamp.format(new Date(note.createdAt)) : undefined}
    onClose={note ? back : close} className="mobile-documents-sheet"
    headerAction={note && <GlassButton type="button" className="panel-close order-first" aria-label={t("ui.back")} onClick={back}>
      <Glyph name="back" className="sm" />
    </GlassButton>}>
    <div hidden={Boolean(note)}><div className="mobile-documents-list">
      {records.data ? <Suspense fallback={loading}>
        <DocumentInbox key={warrantyId} warrantyId={warrantyId} inbound={inbound} mark={mark} records={records.data} onNote={openNote} close={close} />
      </Suspense> : records.isPaused ? <p role="status">{t("RoadTripDetails.youAreOffline")}</p>
        : records.isError ? <button type="button" className="btn-ghost" onClick={() => void records.refetch()}>{t("DocumentInbox.retry")}</button>
        : loading}
    </div></div>
    {note && <div ref={noteContent} tabIndex={-1}><CarNoteBody note={note} /></div>}
  </MobileSheet>;
}
