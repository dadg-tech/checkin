import { language, t } from "../lib/i18n.ts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CarIssue, CarPassport, CarRecallCheck, CarResponse, RecallCheckListResponse, RecallCheckStatus } from "@shared/types";
import type { CampaignKind, CampaignMarket, RecallCampaign } from "../../../shared/recalls/schema.ts";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { writeClipboard } from "../lib/clipboard.ts";
import { todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { useModuleFeatures } from "../lib/module-features.ts";
import { bmwTypeCode } from "../lib/vin.ts";
import { useBmwCatalogQuery, useCreateIssueMutation } from "../lib/queries.ts";
import { radarMarker, radarQuestion } from "../lib/radar-engine.ts";
import { hasFreeRecallRepair, loadRecallCatalog, matchRecallCampaigns, recallCatalog, recallCheckId } from "../lib/recalls.ts";

const statuses: Record<RecallCheckStatus, string> = {
  not_affected: t("RecallCampaigns.vinNotAffected"),
  completed: t("RecallCampaigns.completedAtTheDealer"),
  planned: t("RecallCampaigns.scheduled"),
};
const kinds: Record<CampaignKind, string> = {
  recall: t("RecallCampaigns.recall"),
  tsb: t("RecallCampaigns.technicalServiceBulletinTSB"),
  service_action: t("RecallCampaigns.serviceCampaign"),
};
const markets: Record<CampaignMarket, string> = {
  RU: t("RecallCampaigns.russia"),
  CN: t("RecallCampaigns.china"),
  US: t("RecallCampaigns.unitedStates"),
  EU: t("RecallCampaigns.eu"),
  GLOBAL: t("RecallCampaigns.international"),
};

export function RecallCampaigns({ car, passport, issues, isOffline, onNotify }: {
  car: CarResponse;
  passport?: CarPassport;
  issues?: CarIssue[];
  isOffline: boolean;
  onNotify: (message: string) => void;
}) {
  const { api, key } = useCarScope();
  const access = useGarageAccess();
  const client = useQueryClient();
  const createQuestion = useCreateIssueMutation();
  const { vin, engine, productionDate } = passport ?? {};
  const profile = { ...car, vin, engine, productionDate };
  const catalog = recallCatalog(profile, useModuleFeatures().bmw);
  const decodeVin = catalog === "bmw" && !!vin && !!bmwTypeCode(vin);
  const bmwCatalog = useBmwCatalogQuery(decodeVin);
  const reference = useQuery({
    queryKey: ["recall-catalog", catalog, language],
    enabled: catalog !== undefined,
    queryFn: () => catalog ? loadRecallCatalog(catalog, language) : Promise.resolve([]),
    staleTime: Infinity,
  });
  const decoded = decodeVin ? bmwCatalog.data?.lookupBMW(vin) : undefined;
  const matches = catalog && !(decodeVin && bmwCatalog.isPending)
    ? matchRecallCampaigns(reference.data ?? [], profile, decoded) : [];
  const checksKey = key(["recall-checks"]);
  const checks = useQuery({
    queryKey: checksKey,
    queryFn: ({ signal }) => api.getRecallChecks(signal),
    enabled: matches.length > 0,
  });
  const saveCheck = useMutation({
    networkMode: "always",
    mutationFn: async ({ id, status }: { id: string; status: RecallCheckStatus | "" }) =>
      status ? api.saveRecallCheck(id, { status }) : api.deleteRecallCheck(id),
    onSuccess: (saved, { id }) => {
      client.setQueryData<RecallCheckListResponse>(checksKey, (current) => ({
        items: [...(current?.items ?? []).filter((check) => check.campaignId !== id), ...(saved ? [saved] : [])],
      }));
      return client.invalidateQueries({ queryKey: checksKey });
    },
    onError: (error) => onNotify(getErrorMessage(error)),
  });

  if (reference.isError && !isOffline) {
    return <div className="maintenance-query-state" role="status">
      <span>{t("RecallCampaigns.recallAndTSBCatalogUnavailable")}</span>
      <button type="button" className="section-action" onClick={() => void reference.refetch()}>{t("RecallCampaigns.retry")}</button>
    </div>;
  }
  if (!matches.length) return null;

  const checksById = new Map(checks.data?.items.map((check) => [check.campaignId, check]));
  const reviewed: RecallCampaign[] = [];
  const open: RecallCampaign[] = [];
  for (const campaign of matches) {
    const status = checksById.get(recallCheckId(campaign))?.status;
    (status === "completed" || status === "not_affected" ? reviewed : open).push(campaign);
  }
  const readOnly = isOffline || !access.canWriteNonFuel || Boolean(car.archivedAt);

  async function addQuestion(campaign: RecallCampaign) {
    const question = radarQuestion({
      id: recallCheckId(campaign),
      title: campaign.title,
      check: `${campaign.campaignCode}. ${campaign.check}`,
      markerPrefix: "recall",
    }, car.odometerKm, todayIso());
    try {
      await createQuestion.mutateAsync(question);
    } catch (error) {
      onNotify(getErrorMessage(error));
    }
  }

  function renderCampaign(campaign: RecallCampaign) {
    const id = recallCheckId(campaign);
    const check = checksById.get(id);
    const marker = radarMarker(id, "recall");
    const added = issues?.some((issue) => issue.status === "open" && issue.description.startsWith(`${marker} `))
      || (createQuestion.isSuccess && createQuestion.variables?.description?.startsWith(`${marker} `));
    const source = campaign.source.split(" · ")[0]?.replace("BMW США", "BMW");
    const publisher = campaign.market === "US" && campaign.kind === "recall" &&
      campaign.url.includes("/odi/rcl/") ? "NHTSA" : source;
    return (
      <article key={campaign.id} className="maintenance-row">
        <div className="ios-row static">
          <div className="maintenance-row-text grid gap-1 min-w-0">
            <span className="maintenance-meta">{kinds[campaign.kind]} · {markets[campaign.market]} · {publisher}</span>
            <h3 className="maintenance-row-title recall-title">{campaign.title}</h3>
            <span className="maintenance-meta">{campaign.campaignCode} · {campaign.scope}</span>
            {hasFreeRecallRepair(campaign) && (
              <span className="maintenance-badge inline-flex items-center wrap-anywhere" data-level="due_soon">{t("RecallCampaigns.freeInspectionOrReplacementAtTheDealer")}</span>
            )}
          </div>
        </div>
        <div className="maintenance-actions maintenance-row-actions">
          <a className="maintenance-action" href={campaign.url} target="_blank" rel="noreferrer">{t("RecallCampaigns.source")}</a>
          {campaign.vinCheckUrl ? (
            <a className="maintenance-action" href={campaign.vinCheckUrl} target="_blank" rel="noreferrer">{t("RecallCampaigns.checkVIN")}</a>
          ) : (
            <span className="maintenance-meta">{t("RecallCampaigns.giveTheDealerYourVINAndTheCampaign")} {campaign.check}</span>
          )}
          {added ? <span className="maintenance-meta">{t("RecallCampaigns.addedToWorkshopQuestions")}</span> : (
            <button type="button" className="maintenance-action" disabled={readOnly || createQuestion.isPending}
              onClick={() => void addQuestion(campaign)}>{t("RecallCampaigns.addToWorkshopQuestions")}</button>
          )}
          <RecallStatus
            title={campaign.title}
            check={check}
            disabled={readOnly || !checks.data || checks.isError || saveCheck.isPending ||
              (check !== undefined && !access.canChangeRecord(check.createdBy))}
            onChange={(status) => saveCheck.mutate({ id, status })}
          />
        </div>
      </article>
    );
  }

  return (
    <section className="section-block" aria-labelledby="recall-campaigns-heading">
      <div className="section-head flex items-center justify-between gap-2 flex-wrap">
        <h2 className="section-title" id="recall-campaigns-heading">{t("RecallCampaigns.recallsAndTSBs")}</h2>
        {vin && <button type="button" className="maintenance-action" onClick={async () => {
          onNotify(await writeClipboard(vin) ? t("RecallCampaigns.vinCopied") : t("RecallCampaigns.couldNotCopyVIN"));
        }}>{t("RecallCampaigns.copyVIN")}</button>}
      </div>
      <div className="ios-group">
        <p className="maintenance-empty">{t("RecallCampaigns.campaignsAreListedByModelAndYearAsk")}</p>
        {checks.isError && (
          <div className="maintenance-query-state" role="status">
            <span>{t("RecallCampaigns.couldNotLoadCheckStatuses")}</span>
            {!isOffline && <button type="button" className="section-action" onClick={() => void checks.refetch()}>{t("RecallCampaigns.retry")}</button>}
          </div>
        )}
        {open.map(renderCampaign)}
        {reviewed.length > 0 && (
          <details>
            <summary className="recall-reviewed">{t("RecallCampaigns.reviewedCampaigns")} · {reviewed.length}</summary>
            {reviewed.map(renderCampaign)}
          </details>
        )}
      </div>
    </section>
  );
}

function RecallStatus({ title, check, disabled, onChange }: {
  title: string;
  check?: CarRecallCheck;
  disabled: boolean;
  onChange: (status: RecallCheckStatus | "") => void;
}) {
  return (
    <div className="maintenance-actions recall-status">
      <select className="maintenance-action" aria-label={t("RecallCampaigns.checkStatusTitle", { title: title })}
        disabled={disabled} value={check?.status ?? ""} onChange={(event) => {
          const value = event.target.value as RecallCheckStatus;
          if (Object.hasOwn(statuses, value)) onChange(value);
        }}>
        <option value="" disabled>{t("RecallCampaigns.setCheckStatus")}</option>
        {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      {check && <button type="button" className="maintenance-action" disabled={disabled}
        aria-label={t("RecallCampaigns.clearStatusTitle", { title: title })} onClick={() => onChange("")}>{t("RecallCampaigns.clear")}</button>}
    </div>
  );
}
