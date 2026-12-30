import "../styles/records.css";
import "../styles/secondary.css";
import { t } from "../lib/i18n.ts";
import { useLayoutEffect, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import type { Inspection, InspectionTemplate, InspectionTemplateInput } from "@shared/types";
import { getErrorMessage, isRetryableWriteError } from "../lib/api.ts";
import { formatDateRu } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { inspectionPresets, inspectionTemplateSchema } from "../lib/inspections.ts";
import { formatOdometerKm } from "../lib/money.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import {
  useCarQuery,
  useCreateInspectionMutation,
  useDeleteInspectionTemplateMutation,
  useInspectionsQuery,
  useInspectionTemplatesQuery,
  useSaveInspectionTemplateMutation,
  useTiresQuery,
} from "../lib/queries.ts";
import { currentSeason, seasonalPresets, seasons, tirePreparation, type Season } from "../lib/seasonal-preparation.ts";
import { Sheet } from "../ui/Sheet.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useDiscardChanges, useSheetTelegramBack } from "../ui/useDiscardChanges.tsx";
import { MaintenanceField, MaintenanceFormSheet, MaintenanceInput } from "./MaintenanceFormSheet.tsx";
import "./InspectionsSheet.css";

type Draft = InspectionTemplateInput & { id?: number };
type View = { kind: "list" } | { kind: "edit"; draft: Draft } | { kind: "run"; template: InspectionTemplate };

const seasonNames: Record<Season, string> = {
  Весна: t("InspectionsSheet.spring"),
  Лето: t("InspectionsSheet.summer"),
  Осень: t("InspectionsSheet.autumn"),
  Зима: t("InspectionsSheet.winter"),
};
const plural = new Intl.PluralRules("ru");

function itemCount(count: number) {
  const form = plural.select(count);
  return t(`${count} ${form === "one" ? "пункт" : form === "few" ? "пункта" : "пунктов"}`, `${count} ${count === 1 ? "item" : "items"}`);
}

interface SheetProps {
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function InspectionsSheet({ onClose, onSaved, draft }: SheetProps & { draft?: InspectionTemplateInput }) {
  const { manageCar } = useGarageAccess();
  const [view, setView] = useState<View>(draft ? { kind: "edit", draft } : { kind: "list" });
  const [season, setSeason] = useState(currentSeason);
  useSheetTelegramBack(onClose, !manageCar || view.kind === "list");
  const toList = () => setView({ kind: "list" });
  const start = (template: InspectionTemplate) => setView({ kind: "run", template });
  const edit = (draft: Draft) => setView({ kind: "edit", draft });

  if (manageCar && view.kind === "run") {
    return <RunInspection template={view.template} onClose={toList} onSaved={onSaved} />;
  }
  if (manageCar && view.kind === "edit") {
    return <TemplateEditor draft={view.draft} onClose={toList} onStart={start} />;
  }
  return (
    <Sheet open formLayout focusOnOpen title={t("InspectionsSheet.inspections")} onClose={onClose}
      leftAction={<button className="sheet-nav-btn left" type="button" onClick={onClose}>{t("InspectionsSheet.close")}</button>}
      rightAction={manageCar && <button className="sheet-nav-btn right" type="button" onClick={() => edit({ name: "", items: [] })}>{t("InspectionsSheet.new")}</button>}>
      {manageCar ? <>
        <SeasonalPreparation season={season} onSelect={setSeason} onEdit={edit} onStart={start} />
        <InspectionTemplates onEdit={edit} onStart={start} />
      </> : <p className="maintenance-meta">{t("R5Service.inspectionHistoryOnly")}</p>}
      <InspectionHistory />
    </Sheet>
  );
}

function QueryStatus({ query }: { query: { isPaused: boolean; error: unknown; refetch: () => unknown } }) {
  if (!query.isPaused && !query.error) return <p className="maintenance-empty" role="status">{t("InspectionsSheet.loading")}</p>;
  return (
    <div className="maintenance-query-state" role="status">
      {query.isPaused ? t("InspectionsSheet.noNetworkConnection") : getErrorMessage(query.error)}
      <button className="section-action" type="button" onClick={() => void query.refetch()}>{t("InspectionsSheet.retry")}</button>
    </div>
  );
}

interface TemplateActions {
  onEdit: (draft: Draft) => void;
  onStart: (template: InspectionTemplate) => void;
}

function SeasonalPreparation({ season, onSelect, onEdit, onStart }: TemplateActions & {
  season: Season;
  onSelect: (season: Season) => void;
}) {
  const { manageCar } = useGarageAccess();
  const car = useCarQuery();
  const tires = useTiresQuery();
  const templates = useInspectionTemplatesQuery();
  const inspections = useInspectionsQuery();
  const preset = seasonalPresets[season];
  const saved = templates.data?.items.find((item) => item.name === preset.name);
  const last = inspections.data?.items.find((item) => item.name === preset.name);

  return (
    <section className="section-block inspection-seasonal" aria-label={t("InspectionsSheet.seasonalPreparation")}>
      <h3 className="section-title inspection-heading">{t("InspectionsSheet.seasonalPreparation")}</h3>
      <div className="inspection-seasons grid gap-1" role="group" aria-label={t("InspectionsSheet.season")}>
        {seasons.map((option) => (
          <button type="button" className={season === option ? "maintenance-action primary" : "maintenance-action"}
            aria-pressed={season === option} key={option} onClick={() => onSelect(option)}>
            {seasonNames[option]}
          </button>
        ))}
      </div>
      <div className="form-group">
        <button type="button" className="ios-row maintenance-row-main"
          disabled={!templates.data || !manageCar || !car.data || !!car.data.archivedAt}
          onClick={() => saved ? onStart(saved) : onEdit(preset)}>
          <span className="maintenance-row-text grid gap-1 min-w-0">
            <span className="maintenance-row-title">{preset.name}</span>
            <span className="maintenance-meta">
              {itemCount((saved ?? preset).items.length)} · {saved ? t("InspectionsSheet.yourTemplate") : t("InspectionsSheet.editable")}
            </span>
          </span>
          <span className="inspection-start">{saved ? t("InspectionsSheet.start") : t("InspectionsSheet.open")}</span>
        </button>
      </div>
      {tires.data && car.data && (
        <p className="maintenance-meta">{tirePreparation(season, tires.data, car.data)}</p>
      )}
      {last && <p className="maintenance-meta">
        {t("InspectionsSheet.lastInspection")} {formatDateRu(last.date, 0)} · {last.failedIndexes.length
          ? t("InspectionsSheet.issuesLength", { length: last.failedIndexes.length }) : t("InspectionsSheet.noIssues")}
      </p>}
    </section>
  );
}

function InspectionTemplates({ onEdit, onStart }: TemplateActions) {
  const query = useInspectionTemplatesQuery();
  if (!query.data) return <QueryStatus query={query} />;
  const templates = query.data.items;
  const presets = inspectionPresets.filter((preset) =>
    !templates.some((template) => template.name.toLowerCase() === preset.name.toLowerCase()));
  return (
    <>
      {templates.length > 0 && (
        <section className="section-block">
          <h3 className="section-title inspection-heading">{t("InspectionsSheet.myTemplates")}</h3>
          <div className="form-group">
            {templates.map((template) => (
              <div key={template.id} className="maintenance-row inspection-row">
                <button className="ios-row maintenance-row-main" type="button"
                  aria-label={t("InspectionsSheet.startInspectionName", { name: template.name })} onClick={() => onStart(template)}>
                  <span className="maintenance-row-text grid gap-1 min-w-0">
                    <span className="maintenance-row-title">{template.name}</span>
                    <span className="maintenance-meta">{itemCount(template.items.length)}</span>
                  </span>
                  <span className="inspection-start">{t("InspectionsSheet.start")}</span>
                </button>
                <button type="button" className="inspection-edit section-action"
                  aria-label={t("InspectionsSheet.editName", { name: template.name })} onClick={() => onEdit(template)}>
                  <Icon name="edit" size={18} />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
      {presets.length > 0 && (
        <section className="section-block">
          <h3 className="section-title inspection-heading">{t("InspectionsSheet.builtInTemplates")}</h3>
          <div className="form-group">
            {presets.map((preset) => (
              <button key={preset.name} type="button" className="ios-row plain-sep maintenance-row-main inspection-row"
                aria-label={preset.name} onClick={() => onEdit(preset)}>
                <span className="maintenance-row-title">{preset.name}</span>
                <span className="maintenance-meta">{itemCount(preset.items.length)}</span>
                <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
              </button>
            ))}
          </div>
          <p className="maintenance-meta">{t("InspectionsSheet.youCanEditTheListBeforeStarting")}</p>
        </section>
      )}
    </>
  );
}

function TemplateEditor({ draft, onClose, onStart }: {
  draft: Draft;
  onClose: () => void;
  onStart: (template: InspectionTemplate) => void;
}) {
  const { id } = draft;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const save = useSaveInspectionTemplateMutation();
  const remove = useDeleteInspectionTemplateMutation();
  const { isOnline } = useOfflineQueue();
  const { register, handleSubmit, formState: { errors, isSubmitting, isDirty } } = useForm({
    resolver: zodResolver(inspectionTemplateSchema),
    defaultValues: { name: draft.name, items: draft.items.join("\n") },
  });
  const busy = isSubmitting || save.isPending || remove.isPending;
  const retry = !id && save.isError && isRetryableWriteError(save.error) ? save.variables : null;
  const { requestClose, discardDialog } = useDiscardChanges({ dirty: isDirty || !!retry, busy, onClose });
  function back() {
    if (busy) return;
    if (confirmDelete) setConfirmDelete(false);
    else requestClose();
  }
  const submit = (start: boolean) => handleSubmit((body) => {
    if (busy || confirmDelete || !isOnline) return;
    save.mutate(retry ?? { id, body, idempotencyKey: generateIdempotencyKey() }, { onSuccess: (saved) => start ? onStart(saved) : onClose() });
  });
  return (
    <MaintenanceFormSheet title={id ? t("InspectionsSheet.template") : t("InspectionsSheet.newTemplate")} busy={busy} onClose={back}
      saveDisabled={confirmDelete || !isOnline} onSubmit={submit(false)} error={confirmDelete ? remove.error : save.error}>
      {retry && <p className="maintenance-note">{t("CompleteWorkSheet.resubmitToConfirmThatThisRecordWasSaved")}</p>}
      <fieldset className="form-group maintenance-fields" disabled={busy || confirmDelete || !!retry}>
        <MaintenanceInput label={t("InspectionsSheet.name")} registration={register("name")} error={errors.name?.message} placeholder={t("InspectionsSheet.beforeATrip")} />
        <MaintenanceField label={t("InspectionsSheet.items")} error={errors.items?.message}>
          {(attrs) => (
            <textarea {...attrs} {...register("items")} rows={7} className="inspection-input"
              placeholder={t("InspectionsSheet.tirePressureLowBeamsOilLevel")} />
          )}
        </MaintenanceField>
        <p className="maintenance-note">{t("InspectionsSheet.oneItemPerLineUpTo50Items")}</p>
      </fieldset>
      {!isOnline && <p className="maintenance-note" role="status">{t("api.youReOfflineCheckYourConnectionAndTry")}</p>}
      {!id ? (
        <button className="sheet-primary-btn" type="button" disabled={busy || !isOnline} onClick={submit(true)}>{t("InspectionsSheet.saveAndStart")}</button>
      ) : confirmDelete ? (
        <div className="maintenance-confirm">
          <p>{t("InspectionsSheet.deleteTemplate")}{draft.name}{t("InspectionsSheet.inspectionHistoryAndOpenIssuesWillRemain")}</p>
          <div className="maintenance-actions">
            <button type="button" className="maintenance-action" disabled={busy} onClick={() => setConfirmDelete(false)}>{t("InspectionsSheet.keep")}</button>
            <button type="button" className="maintenance-action danger" disabled={busy || !isOnline}
              onClick={() => remove.mutate(id, { onSuccess: onClose })}>{t("InspectionsSheet.delete")}</button>
          </div>
        </div>
      ) : (
        <button type="button" className="destructive-cell" disabled={busy || !isOnline} onClick={() => setConfirmDelete(true)}>{t("InspectionsSheet.deleteTemplate2")}</button>
      )}
      {discardDialog}
    </MaintenanceFormSheet>
  );
}

function RunInspection({ template, onClose, onSaved }: SheetProps & { template: InspectionTemplate }) {
  const [answers, setAnswers] = useState<Record<number, boolean>>({});
  const short = useMediaQuery("(max-height: 480px)");
  const errorRef = useRef<HTMLDivElement>(null);
  const lastAnswer = useRef<HTMLButtonElement>(null);
  const create = useCreateInspectionMutation();
  const { id, name, items } = template;
  const checked = Object.keys(answers).length;
  const failedIndexes = items.flatMap((_, index) => answers[index] === false ? [index] : []);
  const complete = checked === items.length;
  const retry = create.isError && isRetryableWriteError(create.error) ? create.variables : null;
  const { requestClose, discardDialog } = useDiscardChanges({
    dirty: checked > 0, busy: create.isPending, onClose, telegram: true,
    onKeepEditing: () => {
      const target = retry ? errorRef.current : lastAnswer.current;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "center", behavior: "instant" });
    },
  });
  useLayoutEffect(() => {
    if (!create.error) return;
    errorRef.current?.focus({ preventScroll: true });
    errorRef.current?.scrollIntoView({ block: "center" });
  }, [create.error]);

  function finish() {
    if (!complete || create.isPending) return;
    create.mutate(retry ?? { body: { templateId: id, name, items, failedIndexes }, idempotencyKey: generateIdempotencyKey() }, {
      onSuccess: (result) => {
        const count = result.createdIssueIds.length;
        if (!result.failedIndexes.length) onSaved(t("InspectionsSheet.inspectionCompletedWithNoIssues"));
        else if (!count) onSaved(t("InspectionsSheet.inspectionSavedIssuesAlreadyOpen"));
        else onSaved(t("InspectionsSheet.inspectionSavedNewIssuesCount", { count: count }));
      },
    });
  }

  const submit = <button type="button" className="sheet-primary-btn" disabled={!complete || create.isPending} onClick={finish}>
    {create.isPending ? t("InspectionsSheet.saving") : t("InspectionsSheet.completeInspection")}
  </button>;
  return (
    <Sheet open formLayout focusOnOpen title={t("InspectionsSheet.inspection")} onClose={requestClose} dismissDisabled={create.isPending}
      leftAction={<button className="sheet-nav-btn left" type="button" disabled={create.isPending} onClick={requestClose}>{t("InspectionsSheet.back")}</button>}
      bottomAction={!short && submit}>
      <div className="section-block">
        <h3 className="section-title inspection-heading">{name}</h3>
        <p className="maintenance-meta">{t("InspectionsSheet.rateEachItemFailedChecksWillAppearIn")}</p>
        <div className="maintenance-detail maintenance-meta tnum flex-wrap" role="status">
          <span>{t("InspectionsSheet.checked")} {checked} {t("InspectionsSheet.of")} {items.length}</span>
          <span>{t("InspectionsSheet.failed")} {failedIndexes.length}</span>
        </div>
        <span className="maintenance-progress inspection-progress" aria-hidden="true"><span style={{ width: `${100 * checked / items.length}%` }} /></span>
      </div>
      <div className="form-group">
        {items.map((item, index) => (
          <div className="maintenance-row inspection-row inspection-check" key={item} role="group" aria-label={item}>
            <span className="maintenance-row-title">{item}</span>
            {[true, false].map((ok) => (
              <button type="button" className="maintenance-action" key={String(ok)} disabled={create.isPending || !!retry}
                data-result={ok ? "ok" : "failed"} aria-pressed={answers[index] === ok}
                onClick={event => {
                  lastAnswer.current = event.currentTarget;
                  setAnswers((previous) => ({ ...previous, [index]: ok }));
                }}>
                {ok ? t("InspectionsSheet.pass") : t("InspectionsSheet.fail")}
              </button>
            ))}
          </div>
        ))}
      </div>
      {create.error && <div className="sheet-error-box" role="alert" ref={errorRef} tabIndex={-1}>
        {getErrorMessage(create.error)}{retry && <> {t("CompleteWorkSheet.resubmitToConfirmThatThisRecordWasSaved")}</>}
      </div>}
      {short && submit}
      {discardDialog}
    </Sheet>
  );
}

function InspectionHistory() {
  const query = useInspectionsQuery();
  const entries = query.data?.items;
  return (
    <section className="section-block">
      <h3 className="section-title inspection-heading">{t("InspectionsSheet.inspectionHistory")}</h3>
      <div className="form-group">
        {!entries ? <QueryStatus query={query} /> : entries.length ? (
          entries.map((entry) => <InspectionResult key={entry.id} entry={entry} />)
        ) : <p className="maintenance-empty">{t("InspectionsSheet.completedInspectionResultsWillAppearHere")}</p>}
      </div>
    </section>
  );
}

function InspectionResult({ entry }: { entry: Inspection }) {
  const [expanded, setExpanded] = useState(false);
  const failed = entry.failedIndexes.length;
  return (
    <div className="maintenance-row">
      <button type="button" className="ios-row maintenance-row-main inspection-result"
        aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span className="maintenance-row-text grid gap-1 min-w-0">
          <span className="maintenance-row-title">{entry.name}</span>
          <span className="maintenance-meta">
            {formatDateRu(entry.date, 0)}
            {entry.odometerKm !== null && ` · ${formatOdometerKm(entry.odometerKm)}`}
          </span>
        </span>
        <span className="maintenance-badge inline-flex items-center wrap-anywhere" data-level={failed ? "overdue" : "ok"}>
          {failed ? t("InspectionsSheet.failedFailed", { failed: failed }) : t("InspectionsSheet.allPassed")}
        </span>
        <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
      </button>
      {expanded && (
        <ul className="inspection-results">
          {entry.items.map((item, index) => {
            const failed = entry.failedIndexes.includes(index);
            return <li key={item}><span>{item}</span><strong data-failed={failed}>{failed ? t("InspectionsSheet.fail") : t("InspectionsSheet.pass")}</strong></li>;
          })}
        </ul>
      )}
    </div>
  );
}
