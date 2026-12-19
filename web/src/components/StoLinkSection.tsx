import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { StoLink } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { LOG_LABELS } from "../lib/maintenance-format.ts";
import { buildMasterBrief } from "../lib/master-brief.ts";
import { formatOdometerKm } from "../lib/money.ts";
import { partPositionLabel } from "../lib/parts.ts";
import { carOptions, queryKeys, useServiceMapQuery, useSymptomsQuery } from "../lib/queries.ts";
import { findRecurrences } from "../lib/recurrence.ts";
import { retrofitStatuses } from "../lib/retrofits.ts";
import { zoneNames } from "../lib/service-map.ts";
import { shareLink } from "../lib/share-link.ts";
import { UploadIcon } from "./Icons.tsx";
import { CopyField, formatTokenDate } from "./TokenControls.tsx";

type Selection = {
  symptomIds: Set<number>;
  repairIds: Set<number>;
  retrofitIds: Set<number>;
  partIds: Set<string>;
};

type ToggleID<K extends keyof Selection> = Selection[K] extends Set<infer V> ? V : never;

const emptySelection: Selection = {
  symptomIds: new Set(),
  repairIds: new Set(),
  retrofitIds: new Set(),
  partIds: new Set(),
};

function symptomMediaLabel(contentType?: string) {
  if (!contentType) return "";
  if (contentType.startsWith("image/")) return "фото";
  if (contentType.startsWith("video/")) return "видео";
  return "аудио";
}

function CheckGroup<T>({
  title, hint, options, onToggle,
}: {
  title: string;
  hint: string;
  options: { id: T; checked: boolean; title: string; meta: string }[];
  onToggle: (id: T) => void;
}) {
  return (
    <fieldset className="sto-link-group">
      <legend>{title}</legend>
      <p className="service-book-screen-note">{hint}</p>
      {options.length ? (
        <div className="sto-link-options">
          {options.map(option => (
            <label className="sto-link-option" key={String(option.id)}>
              <input type="checkbox" checked={option.checked} onChange={() => onToggle(option.id)} />
              <span>
                <strong>{option.title}</strong>
                <small>{option.meta}</small>
              </span>
            </label>
          ))}
        </div>
      ) : <p className="service-book-screen-note">Пока нечего выбрать.</p>}
    </fieldset>
  );
}

function StoLinkBuilder({
  active, busy, onCancel, onCreated,
}: {
  active: boolean;
  busy: boolean;
  onCancel: () => void;
  onCreated: (link: StoLink) => void;
}) {
  const { api, key } = useCarScope();
  const symptoms = useSymptomsQuery();
  const map = useServiceMapQuery();
  const retrofits = useQuery({
    queryKey: key(queryKeys.retrofitProjects),
    queryFn: ({ signal }) => api.getRetrofitProjects(signal),
    gcTime: 0, networkMode: "always",
  });
  const parts = useQuery({
    queryKey: key(queryKeys.partsPlan),
    queryFn: ({ signal }) => api.getPartsPlan(signal),
    gcTime: 0, networkMode: "always",
  });
  const [selection, setSelection] = useState<Selection>(emptySelection);
  const [expiresInDays, setExpiresInDays] = useState(7);
  const create = useMutation({
    mutationFn: () => api.createStoLink({
      symptomIds: [...selection.symptomIds],
      repairIds: [...selection.repairIds],
      retrofitIds: [...selection.retrofitIds],
      partIds: [...selection.partIds],
      expiresInDays,
    }),
    gcTime: 0, networkMode: "always",
    onSuccess: onCreated,
  });

  const queries = [symptoms, map, retrofits, parts];
  const failed = queries.filter(query => query.isError);
  if (failed.length) {
    return (
      <div className="sto-link-builder" role="alert">
        <p>Не удалось загрузить данные для подборки. {getErrorMessage(failed[0]!.error)}</p>
        <button type="button" className="service-book-btn" onClick={() => failed.forEach(query => void query.refetch())}>
          Повторить
        </button>
        <button type="button" className="service-book-btn" onClick={onCancel}>Отмена</button>
      </div>
    );
  }
  if (!symptoms.data || !map.data || !retrofits.data || !parts.data) {
    return <p role="status" className="service-book-screen-note">Загружаем записи для подборки…</p>;
  }

  function toggleSet<T>(set: Set<T>, id: T) {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }
  function toggle<K extends keyof Selection>(field: K, id: ToggleID<K>) {
    setSelection(current => ({ ...current, [field]: toggleSet(current[field] as Set<ToggleID<K>>, id) }));
    create.reset();
  }
  const total = selection.symptomIds.size + selection.repairIds.size + selection.retrofitIds.size + selection.partIds.size;
  const year = Number(todayIso().slice(0, 4));
  const logs = map.data.logs.filter(log => log.kind !== "document");

  return (
    <div className="sto-link-builder">
      <p className="service-book-screen-note">
        Мастер увидит название машины, модификацию, пробег, VIN с маской и только отмеченные ниже записи.
        Расходы, суммы, личные комментарии, файлы и остальная история скрыты.
        {active && " Новая ссылка заменит действующую."}
      </p>
      <CheckGroup
        title="Симптомы"
        hint="Выберите жалобы, которые нужно объяснить мастеру. Фото, видео и аудио из выбранных записей откроются по ссылке."
        options={symptoms.data.items.map(entry => ({
          id: entry.id,
          checked: selection.symptomIds.has(entry.id),
          title: entry.note,
          meta: [
            formatDateRu(entry.date, year),
            entry.odometerKm == null ? "Нет пробега" : formatOdometerKm(entry.odometerKm),
            symptomMediaLabel(entry.contentType),
          ].filter(Boolean).join(" · "),
        }))}
        onToggle={id => toggle("symptomIds", id)}
      />
      <CheckGroup
        title="Связанные прошлые ремонты"
        hint="Работы, которые помогут мастеру не повторять диагностику. Комментарии, суммы и файлы не попадут в ссылку."
        options={logs.map(log => ({
          id: log.id,
          checked: selection.repairIds.has(log.id),
          title: log.title,
          meta: [
            formatDateRu(log.doneDate, year),
            LOG_LABELS[log.kind],
            log.odometerKm == null ? null : formatOdometerKm(log.odometerKm),
          ].filter(Boolean).join(" · "),
        }))}
        onToggle={id => toggle("repairIds", id)}
      />
      <CheckGroup
        title="Модификации и дооснащение"
        hint="Проекты, которые меняют устройство машины. Ссылка покажет только название, статус и список деталей и работ без цен и заметок."
        options={retrofits.data.items.map(project => ({
          id: project.id,
          checked: selection.retrofitIds.has(project.id),
          title: project.title,
          meta: [
            retrofitStatuses[project.status],
            project.items.length ? `Позиций: ${project.items.length}` : null,
          ].filter(Boolean).join(" · "),
        }))}
        onToggle={id => toggle("retrofitIds", id)}
      />
      <CheckGroup
        title="Купленные детали"
        hint="Отметьте детали из плана покупки, которые уже есть у вас с собой. Ссылки на товар и цены не передаются."
        options={parts.data.items.map(item => ({
          id: item.id,
          checked: selection.partIds.has(item.id),
          title: item.name,
          meta: [
            zoneNames[item.zone],
            partPositionLabel(item),
            [item.manufacturer, item.sku].filter(Boolean).join(" · "),
          ].join(" · "),
        }))}
        onToggle={id => toggle("partIds", id)}
      />
      <div className="sto-link-expiry">
        <label>
          Срок действия
          <select value={expiresInDays} onChange={event => {
            setExpiresInDays(Number(event.target.value));
            create.reset();
          }}>
            <option value={1}>1 день</option>
            <option value={3}>3 дня</option>
            <option value={7}>7 дней</option>
            <option value={14}>14 дней</option>
            <option value={30}>30 дней</option>
          </select>
        </label>
        <p className="service-book-screen-note">После этого срока ссылка и медиафайлы перестанут открываться. Доступ можно отозвать раньше.</p>
      </div>
      {create.isError && <p className="service-book-screen-note" role="alert">{getErrorMessage(create.error)}</p>}
      <div className="service-book-toolbar-row">
        <button type="button" className="service-book-btn primary" disabled={!total || create.isPending || busy}
          onClick={() => create.mutate()}>
          <UploadIcon size={18} />
          {create.isPending ? "Собираем ссылку…" : active ? "Заменить ссылку для СТО" : "Создать ссылку для СТО"}
        </button>
        <button type="button" className="service-book-btn" disabled={create.isPending || busy} onClick={onCancel}>Отмена</button>
      </div>
      {!total && <p className="service-book-screen-note">Отметьте хотя бы одну запись.</p>}
    </div>
  );
}

const briefCopied = "Бриф скопирован — можно вставить в WhatsApp или Telegram";

function MasterBriefAction({ stoUrl, includeParts, disabled }: {
  stoUrl?: string;
  includeParts: boolean;
  disabled?: boolean;
}) {
  const scope = useCarScope();
  const { api, key } = scope;
  const client = useQueryClient();
  const [feedback, setFeedback] = useState("");
  const brief = useMutation({
    networkMode: "always",
    gcTime: 0,
    mutationFn: async () => {
      const [car, passport, symptoms, map, issues, warranties, parts] = await Promise.all([
        client.fetchQuery(carOptions(scope)),
        client.fetchQuery({ queryKey: key(queryKeys.carPassport), queryFn: ({ signal }) => api.getCarPassport(signal) }),
        client.fetchQuery({ queryKey: key(queryKeys.symptoms), queryFn: ({ signal }) => api.getSymptoms(signal) }),
        client.fetchQuery({ queryKey: key(queryKeys.serviceMap), queryFn: ({ signal }) => api.getServiceMap(signal) }),
        client.fetchQuery({ queryKey: key([...queryKeys.issues, "all"]), queryFn: ({ signal }) => api.getIssues("all", signal) }),
        client.fetchQuery({ queryKey: key(queryKeys.warranties), queryFn: ({ signal }) => api.getWarranties(signal) }),
        includeParts
          ? client.fetchQuery({ queryKey: key(queryKeys.partsPlan), queryFn: ({ signal }) => api.getPartsPlan(signal) })
          : { items: [] },
      ]);
      const recentSymptoms = symptoms.items.filter(({ note }) => note.trim())
        .sort((left, right) => right.date.localeCompare(left.date) || right.id - left.id).slice(0, 8);
      const zones = new Map(map.assignments.map((entry) => [`${entry.target}:${entry.id}`, entry.zones]));
      const logs = map.logs.map((log) => ({
        ...log,
        zones: zones.get(`log:${log.id}`),
        expenseId: log.expenseId ?? log.receipt?.expenseId ?? null,
      }));
      const today = todayIso();
      return buildMasterBrief({
        carName: car.name, carSpec: car.spec, vin: passport.vin, plate: passport.plate,
        odometerKm: car.odometerKm > 0 ? car.odometerKm : null,
        symptoms: recentSymptoms,
        recurrences: recentSymptoms.map((symptom) => ({
          symptomNote: symptom.note,
          matches: findRecurrences({
            subject: symptom.note, date: symptom.date, odometerKm: symptom.odometerKm,
            zones: zones.get(`symptom:${symptom.id}`), today, currentOdometerKm: car.odometerKm,
          }, logs, issues.items, warranties.items),
        })),
        parts: parts.items, stoUrl,
      });
    },
  });

  return <div>
    <button type="button" className="service-book-btn" disabled={disabled || brief.isPending}
      onClick={() => { setFeedback(""); brief.mutate(); }}>
      {brief.isPending ? "Готовим бриф…" : "Бриф мастеру"}
    </button>
    {brief.isError && <p role="alert" className="service-book-screen-note">{getErrorMessage(brief.error)}</p>}
    {feedback && <p role="status" className="service-book-screen-note">{feedback}</p>}
    {brief.data && !disabled && !brief.isPending && (
      <details open>
        <summary>Предпросмотр брифа</summary>
        <CopyField label="Текст брифа" value={brief.data} multiline copyLabel="Скопировать бриф"
          onFeedback={(message) => setFeedback(message === "Скопировано" ? briefCopied : message)} />
      </details>
    )}
  </div>;
}

export function StoLinkSection({ inMiniApp, isOffline }: { inMiniApp: boolean; isOffline: boolean }) {
  const { api, key } = useCarScope();
  const { manageCar, editor, readOnly } = useGarageAccess();
  const client = useQueryClient();
  const stateKey = key(queryKeys.stoLink);
  const state = useQuery({
    queryKey: stateKey,
    queryFn: ({ signal }) => api.getStoLink(signal),
    enabled: !editor, gcTime: 0, retry: false, networkMode: "always",
  });
  const [builderOpen, setBuilderOpen] = useState(false);
  const [createdPath, setCreatedPath] = useState("");
  const [feedback, setFeedback] = useState("");
  const revoke = useMutation({
    mutationFn: api.revokeStoLink,
    gcTime: 0, networkMode: "always",
    onSuccess: () => {
      setCreatedPath("");
      setFeedback("Доступ для СТО отозван. Старая ссылка больше не открывается.");
      client.setQueryData(stateKey, { active: false });
    },
    onError: () => void state.refetch(),
  });
  const active = state.data?.active ?? false;
  const expiresAt = state.data?.expiresAt;
  if (editor) {
    return !readOnly && !isOffline
      ? <div className="sto-link-section"><MasterBriefAction includeParts={false} /></div>
      : null;
  }
  if (!state.data && !state.isError) return <p role="status" className="service-book-screen-note">Проверяем ссылку для СТО…</p>;
  if (!manageCar && !active) return null;

  function share(path: string) {
    void shareLink(window.location.origin + path, inMiniApp, "Контекст для СТО · Чек-ин", "Ссылка для СТО скопирована.").then(setFeedback);
  }

  function created(link: StoLink) {
    setBuilderOpen(false);
    setCreatedPath(link.path);
    client.setQueryData(stateKey, { active: true, expiresAt: link.expiresAt });
    share(link.path);
  }

  return (
    <div className="sto-link-section">
      <div className="service-book-toolbar-row">
        <div className="sto-link-heading">
          <h3>Ссылка для СТО</h3>
          <p className="service-book-screen-note">
            Отдельная ссылка для мастера: только выбранные симптомы с фото и видео, модификации, прошлые ремонты и купленные детали.
            Расходы, личные комментарии и остальная история по умолчанию скрыты.
          </p>
        </div>
        {manageCar && !builderOpen && (
          <button type="button" className="service-book-btn" disabled={isOffline || revoke.isPending}
            onClick={() => { setBuilderOpen(true); setFeedback(""); revoke.reset(); }}>
            {active ? "Изменить подборку" : "Собрать ссылку"}
          </button>
        )}
      </div>

      {manageCar && !isOffline && <MasterBriefAction key={createdPath}
        stoUrl={active && createdPath ? window.location.origin + createdPath : undefined}
        includeParts disabled={revoke.isPending || builderOpen} />}

      {state.isError && (
        <p className="service-book-screen-note" role="alert">
          Не удалось проверить ссылку для СТО. {getErrorMessage(state.error)}{" "}
          <button type="button" className="section-action" onClick={() => void state.refetch()}>Повторить</button>
        </p>
      )}

      {builderOpen && manageCar && (
        <StoLinkBuilder active={active} busy={isOffline || revoke.isPending}
          onCancel={() => setBuilderOpen(false)} onCreated={created} />
      )}

      {active && !builderOpen && (
        <div className="service-book-link">
          {createdPath ? (
            <CopyField label="Ссылка для СТО" value={window.location.origin + createdPath} onFeedback={setFeedback} />
          ) : (
            <p className="service-book-screen-note">
              Ссылка действует{expiresAt ? ` до ${formatTokenDate(expiresAt)}` : ""}. Если выпустить новую, прежняя перестанет работать.
            </p>
          )}
          <div className="service-book-toolbar-row">
            {createdPath && <a className="service-book-btn" href={createdPath} target="_blank" rel="noopener noreferrer">Открыть подборку</a>}
            <button type="button" className="inline-danger-btn" disabled={isOffline || revoke.isPending}
              onClick={() => revoke.mutate()}>
              {revoke.isPending ? "Отзываем…" : "Отозвать доступ"}
            </button>
          </div>
        </div>
      )}
      {revoke.isError && <p className="service-book-screen-note" role="alert">{getErrorMessage(revoke.error)}</p>}
      {feedback && <p className="service-book-screen-note" role="status">{feedback}</p>}
    </div>
  );
}
