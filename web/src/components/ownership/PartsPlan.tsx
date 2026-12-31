import { ledgerLabel } from "../../lib/money.ts";
import { t } from '../../lib/i18n.ts';
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PartCandidate, PartCandidateInput, PartPosition, PartTier } from "@shared/types";
import { getErrorMessage } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatDateRu } from "../../lib/date.ts";
import { formatWrappableKopecks, kopecksToInputString, parseRublesToKopecks } from "../../lib/money.ts";
import { groupPartCandidates, PART_TIER_LABELS, partPositionLabel, planBudgetSummary } from "../../lib/parts.ts";
import { queryKeys, useAssistantStatusQuery } from "../../lib/queries.ts";
import { zoneNames } from "../../lib/service-map.ts";
import { parseShopUrl } from "../../lib/shop-links.ts";
import { PartsCartImport } from "./PartsCartImport.tsx";
import { AutodocLink, PartsAppLink, ShopLink } from "../ShopLinks.tsx";
import { CopySku } from "./PartSummary.tsx";

const variantClass = "part-plan-variant grid min-w-0 grid-cols-1 gap-2 pt-3 [border-top:1px_solid_var(--line-strong)] [&>*]:min-w-0";

function VariantFields({ position, item, busy, error, onSave, onCancel }: {
  position: PartPosition;
  item?: PartCandidate;
  busy: boolean;
  error: string;
  onSave: (id: string, candidate: PartCandidateInput) => void;
  onCancel: () => void;
}) {
  const [id] = useState(() => item?.id ?? generateIdempotencyKey());
  const [tier, setTier] = useState<PartTier>(item?.tier ?? "");
  const [manufacturer, setManufacturer] = useState(item?.manufacturer ?? "");
  const [sku, setSku] = useState(item?.sku ?? "");
  const [price, setPrice] = useState(item?.amountKopecks == null ? "" : kopecksToInputString(item.amountKopecks));
  const [url, setUrl] = useState(item?.purchaseUrl ?? "");
  const amountKopecks = parseRublesToKopecks(price);
  const invalidPrice = Boolean(price.trim()) && amountKopecks === null;

  return <form className={variantClass} onSubmit={event => {
    event.preventDefault();
    if (busy || invalidPrice || !sku.trim()) return;
    const { zone, name, axle, side } = position;
    onSave(id, { zone, name, axle, side, tier, manufacturer: manufacturer.trim(),
      sku: sku.trim(), amountKopecks, purchaseUrl: url.trim() });
  }}>
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(8rem,100%),1fr))] gap-2">
      <label>{t("PartsPlan.category")}
        <select value={tier} disabled={busy} onChange={event => setTier(event.target.value as PartTier)}>
          <option value="">{t("PartsPlan.uncategorised")}</option>
          {Object.entries(PART_TIER_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label>{t("PartsPlan.manufacturer")}
        <input value={manufacturer} maxLength={80} readOnly={Boolean(item)} disabled={busy}
          onChange={event => setManufacturer(event.target.value)} />
      </label>
      <label>{t("PartsPlan.partNumber")}
        <input value={sku} required maxLength={80} readOnly={Boolean(item)} disabled={busy}
          onChange={event => setSku(event.target.value)} />
      </label>
      <label>{ledgerLabel(t("PartsPlan.price"))}
        <input value={price} inputMode="decimal" disabled={busy} aria-invalid={invalidPrice || undefined}
          onChange={event => setPrice(event.target.value)} />
      </label>
    </div>
    <label>{t("PartsPlan.productLink")}
      <input type="url" value={url} maxLength={2048} disabled={busy} onChange={event => setUrl(event.target.value)} />
    </label>
    {invalidPrice && <p className="own-error" role="alert">{ledgerLabel(t("PartsPlan.enterAPriceInRoublesForExample1250"))}</p>}
    {error && <p className="own-error" role="alert">{error}</p>}
    <div className="own-actions">
      <button type="submit" className="own-primary" disabled={busy || invalidPrice || !sku.trim()}>{t("PartsPlan.saveOption")}</button>
      <button type="button" disabled={busy} onClick={onCancel}>{t("PartsPlan.cancel")}</button>
    </div>
  </form>;
}

export function PartsPlan({ items, busy, onRemove, onInstall, onSelect, onNew, standalone = false }: {
  items: PartCandidate[];
  busy: boolean;
  standalone?: boolean;
  onRemove?: (id: string) => void;
  onInstall: (item: PartCandidate) => void;
  onSelect: (item: PartCandidate) => void;
  onNew: () => void;
}) {
  const [confirm, setConfirm] = useState<string>();
  const [editing, setEditing] = useState<{ groupKey: string; item?: PartCandidate }>();
  const { manageCar } = useGarageAccess();
  const { api, key, userId, carId } = useCarScope();
  const client = useQueryClient();
  const queryKey = key(queryKeys.partsPlan);
  const save = useMutation({
    networkMode: "always",
    mutationFn: ({ id, candidate }: { id: string; candidate: PartCandidateInput }) => api.savePartCandidate(id, candidate),
    onSuccess: async () => {
      await client.cancelQueries({ queryKey });
      await client.invalidateQueries({ queryKey });
      setEditing(undefined);
    },
  });
  const working = busy || save.isPending;
  const groups = groupPartCandidates(items);
  const budget = planBudgetSummary(groups);
  const aiStatus = useAssistantStatusQuery(manageCar && groups.some(group => group.variants.length >= 2));
  const compareAvailable = manageCar && aiStatus.data?.ownerDraftsAvailable === true;

  function openEditor(groupKey: string, item?: PartCandidate) {
    setConfirm(undefined);
    save.reset();
    setEditing({ groupKey, item });
  }

  return <>
    {!standalone && <PartsAppLink carId={carId} tab="parts">{t("PartsPlan.openInTheSeparatePartsApp")}</PartsAppLink>}
    {manageCar && <PartsCartImport key={`${userId}:${carId}`} busy={working} />}
    <p className="own-note">{items.length
      ? t("PartsPlan.onlyYouCanSeeThisListAfterInstallation")
      : t("PartsPlan.yourPlanIsEmptyFindPartsForThe")}</p>
    {manageCar && !items.length && <button type="button" className="own-primary" disabled={working}
      data-parts-origin="new" onClick={onNew}>{t("Parts.planAPurchase")}</button>}
    {budget.pricedPositions > 0 && (
      <section className="own-ai-reply" aria-label={t("PartsPlan.purchaseBudget")}>
        <p className="own-note">{t(
          `Цены указаны для ${budget.pricedPositions} из ${budget.totalPositions} позиций`,
          `Prices available for ${budget.pricedPositions} of ${budget.totalPositions} ${budget.totalPositions === 1 ? "position" : "positions"}`,
        )}</p>
        <p>{t("PartsPlan.minimum")} <strong>{formatWrappableKopecks(budget.minTotalKopecks)}</strong> {t("PartsPlan.maximum")} <strong>{formatWrappableKopecks(budget.maxTotalKopecks)}</strong></p>
        {budget.savingsKopecks > 0 && <p>{t("PartsPlan.potentialSavings")} <strong>{formatWrappableKopecks(budget.savingsKopecks)}</strong></p>}
      </section>
    )}
    {groups.map(group => {
      const position = group.variants[0]!;
      return <article key={group.key} className="own-card own-stack">
        <header>
          <p className="own-note">{zoneNames[group.zone]}</p>
          <h3>{partPositionLabel({ ...position, name: group.name })}</h3>
          <p className="own-note">{t("PartsPlan.compatibilityUnverified")}</p>
        </header>
        {group.variants.map(item => <div key={item.id} className={variantClass}>
          <div>
            <div className="own-actions">
              {item.tier && <span className="own-privacy-pill inline-flex items-center">{PART_TIER_LABELS[item.tier]}</span>}
              <strong className="whitespace-pre-wrap">{[item.manufacturer, item.sku].filter(Boolean).join(" · ")}</strong>
              <span>{item.amountKopecks == null ? t("PartsPlan.priceUnspecified") : formatWrappableKopecks(item.amountKopecks)}</span>
            </div>
            <p className="own-note">{t("PartsPlan.plannedSince")} {formatDateRu(item.savedAt.slice(0, 10), 0)}</p>
          </div>
          <div className="own-actions">
            {onRemove && <button type="button" className="own-primary" disabled={working}
              data-parts-origin={`install-${item.id}`} onClick={() => onInstall(item)}>{t("PartsPlan.linkToJob")}</button>}
            {item.purchaseUrl && parseShopUrl(item.purchaseUrl)
              ? <ShopLink href={item.purchaseUrl}>{t("PartsPlan.viewProduct")}</ShopLink>
              : <AutodocLink sku={item.sku} brand={item.manufacturer} />}
          </div>
          <details onToggle={event => { if (!event.currentTarget.open && confirm === item.id) setConfirm(undefined); }}>
            <summary className="min-h-tap py-3" aria-label={t("R5Parts.actionsFor", { sku: item.sku })}>{t("R5Parts.variantActions")}</summary>
            <div className="own-actions">
              <CopySku sku={item.sku} />
              {item.purchaseUrl && parseShopUrl(item.purchaseUrl) && <AutodocLink sku={item.sku} brand={item.manufacturer} />}
              <button type="button" data-parts-origin={`select-${item.id}`} disabled={working} onClick={() => onSelect(item)}>{t("PartsPlan.backToPartsSearch")}</button>
              {manageCar && <button type="button" disabled={working} onClick={() => openEditor(group.key, item)}>{t("PartsPlan.editOption")}</button>}
              {onRemove && (confirm === item.id ? <>
                <button type="button" className="own-danger" disabled={working} onClick={() => onRemove(item.id)}>{t("PartsPlan.yesRemove")}</button>
                <button type="button" disabled={working} onClick={() => setConfirm(undefined)}>{t("PartsPlan.cancel")}</button>
              </> : <button type="button" disabled={working} onClick={() => setConfirm(item.id)}>{t("PartsPlan.removeFromPlan")}</button>)}
            </div>
          </details>
        </div>)}
        {compareAvailable && group.variants.length >= 2 && <PartsComparison
          key={JSON.stringify(group.variants.map(({ id, amountKopecks, tier }) => [id, amountKopecks, tier]))}
          position={position} count={group.variants.length} busy={working}
        />}
        {manageCar && (editing?.groupKey === group.key ? <VariantFields key={editing.item?.id ?? "new"}
          item={editing.item} position={position} busy={working} error={save.isError ? getErrorMessage(save.error) : ""}
          onCancel={() => setEditing(undefined)} onSave={(id, candidate) => save.mutate({ id, candidate })} />
          : <div><button type="button" disabled={working} onClick={() => openEditor(group.key)}>{t("PartsPlan.option")}</button></div>)}
      </article>;
    })}
  </>;
}

function PartsComparison({ position, count, busy }: { position: PartPosition; count: number; busy: boolean }) {
  const { api } = useCarScope();
  const comparison = useMutation({
    networkMode: "always",
    gcTime: 0,
    mutationFn: () => {
      const { zone, name, side, axle } = position;
      return api.comparePartsAI({ consent: true, zone, name, side, axle });
    },
  });
  const result = comparison.data;
  return <div className="own-stack">
    <p className="own-note">{count > 8
      ? t("PartsPlan.compareUpTo8OptionsAtATime")
      : t("PartsPlan.forTheComparisonWeLlSendAIThe")}</p>
    <button type="button" disabled={busy || comparison.isPending || count > 8} onClick={() => comparison.mutate()}>
      {comparison.isPending ? t("PartsPlan.comparingOptions") : t("PartsPlan.compareOptionsWithAI")}
    </button>
    {comparison.isError && <p className="own-error" role="alert">{getErrorMessage(comparison.error)}</p>}
    {result && <section className="own-ai-reply own-stack" aria-label={t("PartsPlan.optionComparison")} aria-live="polite">
      <p>{result.summary}</p>
      {result.bestValueLabel && <p><strong>{t("PartsPlan.bySavedPrice")}</strong> · {result.bestValueLabel}</p>}
      {result.tradeoffs.map(({ label, pros, cons }) => <div key={label}>
        <strong>{label}</strong>
        <p>{pros}</p>
        <p>{cons}</p>
      </div>)}
      <strong>{t("PartsPlan.beforeOrdering")}</strong>
      <ul>{result.checkBeforeOrder.map(check => <li key={check}>{check}</li>)}</ul>
    </section>}
  </div>;
}
