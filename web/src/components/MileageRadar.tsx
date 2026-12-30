import { t } from "../lib/i18n.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type {
  CarResponse,
  IssueListResponse,
  MaintenanceOverviewResponse,
  ServiceLogListResponse,
} from "@shared/types";
import type { RadarFamilyId, RadarHit, RadarPack } from "@shared/radar/schema.ts";
import { getErrorMessage } from "../lib/api.ts";
import { todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatOdometerKm } from "../lib/money.ts";
import { detectRadarFamily } from "../lib/radar-router.ts";
import { loadRadarPacks } from "../lib/radar-loader.ts";
import { evaluateRadar, radarPlan, radarQuestion } from "../lib/radar-engine.ts";
import { useCreateIssueMutation, useCreateMaintenanceItemMutation } from "../lib/queries.ts";

type LoadedPacks = {
  family: RadarFamilyId | null;
  packs: { primary?: RadarPack; universal?: RadarPack };
};

export function MileageRadar({
  car,
  vin,
  maintenance,
  issues,
  logs,
  isOffline,
  onNotify,
}: {
  car: CarResponse;
  vin?: string;
  maintenance: UseQueryResult<MaintenanceOverviewResponse>;
  issues: UseQueryResult<IssueListResponse>;
  logs: UseQueryResult<ServiceLogListResponse>;
  isOffline: boolean;
  onNotify: (message: string) => void;
}) {
  const { readOnly } = useGarageAccess();
  const createPlan = useCreateMaintenanceItemMutation();
  const createQuestion = useCreateIssueMutation();
  const pinned = useRef(new Map<string, RadarHit>());
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<LoadedPacks | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const { bmw } = useModuleFeatures();
  const detectedFamily = useMemo(() => detectRadarFamily({
    name: car.name,
    spec: car.spec,
    bodyCode: car.bodyCode,
    vin,
  }), [car.name, car.spec, car.bodyCode, vin]);

  const family = detectedFamily === "bmw" && !bmw ? null : detectedFamily;

  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    void loadRadarPacks(family)
      .then((packs) => {
        if (cancelled) return;
        const expectsPrimary = family !== null && family !== "universal";
        const expectsUniversal = family !== "universal";
        const failed = (expectsPrimary && !packs.primary) || (expectsUniversal && !packs.universal);
        setLoadFailed(failed);
        setLoaded({ family, packs });
      })
      .catch(() => {
        if (cancelled) return;
        setLoadFailed(true);
        setLoaded({ family, packs: {} });
      });
    return () => {
      cancelled = true;
    };
  }, [family, reloadNonce]);

  useEffect(() => {
    if (!isOffline && loadFailed) {
      setReloadNonce((nonce) => nonce + 1);
    }
  }, [isOffline, loadFailed]);

  const ready = maintenance.data !== undefined || maintenance.isError;

  const evaluation = useMemo(() => {
    if (!loaded || loaded.family !== family || !ready) {
      return { hits: [] as RadarHit[], matchedLabel: "", ambiguous: false };
    }
    const history = [
      ...(maintenance.data?.items ?? []).map((item) => ({ title: item.title, text: item.notes })),
      ...(issues.data?.items ?? []).map((issue) => ({ title: issue.title, text: issue.description })),
      ...(logs.data?.items ?? []).map((log) => ({ title: log.title, text: log.comment })),
    ];
    return evaluateRadar({
      name: car.name,
      spec: car.spec,
      vin,
      bodyCode: car.bodyCode,
      odometerKm: car.odometerKm,
    }, loaded.packs, history);
  }, [
    loaded,
    family,
    ready,
    car.name,
    car.spec,
    car.bodyCode,
    car.odometerKm,
    vin,
    maintenance.data,
    issues.data,
    logs.data,
  ]);

  const serverHits = evaluation.hits;

  const hits = useMemo(() => {
    const seen = new Set(serverHits.map((hit) => hit.id));
    const kept = [...pinned.current.values()].filter((hit) => added.has(hit.id) && !seen.has(hit.id));
    return [...serverHits, ...kept];
  }, [serverHits, added]);

  if (!hits.length && !evaluation.ambiguous) return null;

  async function run(hit: RadarHit, kind: "plan" | "question") {
    if (readOnly || isOffline || added.has(hit.id) || pending) return;
    setPending(`${hit.id}:${kind}`);
    try {
      if (kind === "plan") await createPlan.mutateAsync(radarPlan(hit));
      else await createQuestion.mutateAsync(radarQuestion(hit, car.odometerKm, todayIso()));
      pinned.current.set(hit.id, hit);
      setAdded((current) => new Set(current).add(hit.id));
    } catch (error) {
      onNotify(getErrorMessage(error));
    } finally {
      setPending(null);
    }
  }

  const familyLabel = loaded?.packs.primary?.label?.trim() ?? "";
  const matchedLabel = evaluation.matchedLabel.trim();
  const subject = [familyLabel, matchedLabel].filter(Boolean).join(" · ");
  const subtitle = subject
    ? t(`Проверенные точки внимания для ${subject} в ближайшие 10 000 км. Справочник не прогнозирует поломку и не назначает замену.`, `Checks for ${subject} over the next ${formatOdometerKm(10000)}. These are inspection tips, not failure predictions or replacement instructions.`)
    : t("MileageRadar.checksForYourCarOverTheNextFormatOdometerKm");

  return (
    <section className="section-block" aria-labelledby="mileage-radar-heading">
      <div className="section-head flex items-center justify-between gap-2 flex-wrap">
        <h2 className="section-title" id="mileage-radar-heading">{t("MileageRadar.mileageRadar")}</h2>
      </div>
      <div className="ios-group">
        <p className="maintenance-empty">{subtitle}</p>
        {evaluation.ambiguous && (
          <p className="maintenance-meta">
            {t("MileageRadar.addTheEngineOrTransmissionCodeToYour")}
          </p>
        )}
        {hits.map((hit) => {
          const busy = pending?.startsWith(`${hit.id}:`) ?? false;
          const done = added.has(hit.id);
          return (
            <div className="maintenance-row" key={hit.id}>
              <div className="ios-row static maintenance-row-main">
                <span className="maintenance-row-text grid gap-1 min-w-0">
                  <span className="maintenance-row-title">{hit.title}</span>
                  <span className="maintenance-meta">
                    {hit.system}
                    {" · "}
                    {hit.matchedBy}
                    {" · "}
                    {hit.status === "overdue"
                      ? t("MileageRadar.windowPassedAskNow")
                      : t("MileageRadar.askBeforeFormatOdometerKm", { formatOdometerKm: formatOdometerKm(hit.dueOdometerKm) })}
                  </span>
                </span>
              </div>
              {done ? (
                <div className="maintenance-actions maintenance-row-actions">
                  <span className="maintenance-meta">{t("MileageRadar.added")}</span>
                </div>
              ) : (
                <div className="maintenance-actions maintenance-row-actions">
                  <button type="button" className="maintenance-action primary"
                    disabled={isOffline || readOnly || busy || pending !== null}
                    onClick={() => void run(hit, "plan")}>{t("MileageRadar.addToMaintenance")}</button>
                  <button type="button" className="maintenance-action"
                    disabled={isOffline || readOnly || busy || pending !== null}
                    onClick={() => void run(hit, "question")}>{t("MileageRadar.askTheWorkshop")}</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
