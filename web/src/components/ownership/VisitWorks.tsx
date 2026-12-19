import { ledgerLabel } from "../../lib/money.ts";
import { t } from '../../lib/i18n.ts';
import { useModuleFeatures } from "../../lib/module-features.ts";
import { useMemo, useState, type ReactNode } from "react";
import type { AgreedEstimate, InstalledPart, PriceBreakdown, ServiceMapLog, ServiceZone, Supply, SupplyUse, WorkOrderLine } from "@shared/types";
import { formatDateRu } from "../../lib/date.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatWrappableKopecks, kopecksToInputString, parseRublesToKopecks } from "../../lib/money.ts";
import { discOperation, includesBrakePads, operations, suggestOperation } from "../../lib/operations.ts";
import { partHistories, partPositionLabel } from "../../lib/parts.ts";
import { useBmwClubQuery, useServiceMapQuery, useSuppliesQuery } from "../../lib/queries.ts";
import { zoneIds, zoneNames } from "../../lib/service-map.ts";
import { formatSupplyQuantity, parseSupplyQuantity, SUPPLY_LOCATIONS, supplyQuantityInput } from "../../lib/supplies.ts";
import { stockForWork, visitWorksFromText } from "../../lib/visit-works.ts";
import { suggestWork } from "../../lib/work-order.ts";
import { PartPositionFields } from "./PartPositionFields.tsx";
import { useVisitTargets } from "./useVisitTargets.ts";

type VisitPart = NonNullable<WorkOrderLine["parts"]>[number];

export function useSuggestVisitWorks() {
  const { calendar, open, parts, items, issues, history } = useVisitTargets();
  return {
    ready: !calendar.isPending && !open.isPending && (!history || !parts.isPending),
    suggest: (text: string, paidKopecks: number, estimate?: AgreedEstimate | null) =>
      visitWorksFromText(text, paidKopecks, { items, issues, history, estimate }),
  };
}

function replace<T>(list: T[], index: number, value: Partial<T>) {
  return list.map((row, i) => i === index ? { ...row, ...value } : row);
}

function WorkDetails({ expanded, children }: { expanded: boolean; children: ReactNode }) {
  // Editing the first character of a new row must not collapse the editor.
  const [initiallyOpen] = useState(expanded);
  return <details className="own-card" open={initiallyOpen}
    onInvalidCapture={e => { e.currentTarget.open = true; }}>{children}</details>;
}

function LinkTarget({ label, empty, targets, value, match, linked, onChange }: {
  label: string; empty: string; targets: { id: number; title: string }[];
  value?: number; match?: number; linked?: boolean; onChange: (id?: number) => void;
}) {
  if (targets.length === 0 && !value) return null;
  const stale = value && !targets.some(target => target.id === value);
  const suggestion = !value && targets.find(target => target.id === match);
  return <>
    <label>{label}
      <select value={value ?? ""} onChange={e => onChange(Number(e.target.value) || undefined)}
        ref={node => { node?.setCustomValidity(stale ? t("VisitWorks.recordUnavailableChangeYourSelection") : ""); }}>
        <option value="">{empty}</option>
        {stale && <option disabled value={value}>{t("VisitWorks.recordUnavailable")}</option>}
        {targets.map(target => <option key={target.id} value={target.id}>{target.title}</option>)}
      </select>
    </label>
    {suggestion && <button type="button" onClick={() => onChange(suggestion.id)}>
      {linked ? t("VisitWorks.updateLinkedTask") : label} {t("VisitWorks.title", { title: suggestion.title })}
    </button>}
  </>;
}

// Keep the text as typed while editing decimals (e.g. "7,"), but store only
// integer kopecks / millilitres in the request. Invalid entries block submit.
function NumberField({ label, value, supply, required, validation, onChange }: {
  label: string;
  value?: number | null;
  supply?: Supply;
  required?: boolean;
  validation?: string;
  onChange: (value: number | null) => void;
}) {
  function parse(text: string) {
    if (!text.trim() && !supply) return null;
    return (supply ? parseSupplyQuantity(text, supply.unit) : parseRublesToKopecks(text)) ?? 0;
  }
  const [raw, setRaw] = useState("");
  const input = parse(raw) === (value ?? null) ? raw : !value ? ""
    : supply ? supplyQuantityInput({ unit: supply.unit, quantity: value }) : kopecksToInputString(value);
  const error = value === 0 && !(required && !input)
    ? !supply ? t("VisitWorks.enterAnAmountGreaterThanZeroWithUp")
      : supply.unit === "ml" ? t("VisitWorks.enterTheVolumeInLitres") : t("VisitWorks.enterAWholeNumber")
    : supply && value && value > supply.quantity ? t("VisitWorks.thereIsInsufficientStockAfterAccountingForOther") : validation ?? "";
  return <label>{label}
    <input inputMode={supply?.unit === "pcs" ? "numeric" : "decimal"} required={!!supply || required}
      ref={node => { node?.setCustomValidity(error); }} value={input}
      onChange={event => { setRaw(event.target.value); onChange(parse(event.target.value)); }} />
    {error && <span className="own-error">{error}</span>}
  </label>;
}

// Changing the confirmed figures or operation always clears permission to share.
function splitPrice(total: number, operation: string, laborKopecks = 0): PriceBreakdown {
  return { operation, laborKopecks, materialsKopecks: Math.max(0, total - laborKopecks), share: false };
}

function OperationPrice({ title, amount, value, parts, club, bmwClub, duplicate, onChange }: {
  title: string;
  amount: number;
  value?: PriceBreakdown;
  parts?: VisitPart[];
  club: ReturnType<typeof useBmwClubQuery>;
  bmwClub: boolean;
  duplicate: boolean;
  onChange: (price?: PriceBreakdown) => void;
}) {
  const { manageCar } = useGarageAccess();
  if (!value) {
    if (!amount) return null;
    return <button type="button" onClick={() => onChange(splitPrice(amount, suggestOperation(title) ?? ""))}>
      {t("VisitWorks.splitLabourAndMaterials")}
    </button>;
  }
  const { operation, laborKopecks, materialsKopecks, share } = value;
  const scope = operations.find(item => item.code === operation)?.scope;
  const includesPads = discOperation(operation) && (includesBrakePads(title) || parts?.some(part => includesBrakePads(part.name)));
  const invalid = !amount ? t("VisitWorks.enterTheTotalCostIncludingPartsFirst")
    : includesPads ? t("VisitWorks.separateBrakePadsFromDiscReplacementOrRemove")
    : laborKopecks > amount ? t("VisitWorks.labourExceedsTheTotalCost")
    : laborKopecks + materialsKopecks !== amount ? t("VisitWorks.thePriceChangedCheckTheLabourCost") : "";
  const enrolled = bmwClub && manageCar && club.isSuccess && !!club.data.variant;
  const ready = !!operation && laborKopecks > 0 && !invalid;
  const warning = share && !enrolled ? t("VisitWorks.couldNotConfirmClubMembershipUncheckTheBox") : "";
  return <div className="own-stack">
    <label>{t("VisitWorks.job")}
      <select value={operation} required onChange={event => onChange(splitPrice(amount, event.target.value, laborKopecks))}>
        <option value="">{t("VisitWorks.chooseAJob")}</option>
        {operations.map(item => <option key={item.code} value={item.code}>{item.shortTitle ?? item.title}</option>)}
      </select>
    </label>
    {scope && <p className="own-note">{scope}</p>}
    <NumberField label={ledgerLabel(t("VisitWorks.labourOnly"))} value={laborKopecks} required validation={invalid}
      onChange={price => onChange(splitPrice(amount, operation, price ?? 0))} />
    {amount > 0 && <button type="button" onClick={() => onChange(splitPrice(amount, operation, amount))}>
      {t("VisitWorks.withoutMaterials")}
    </button>}
    <p className="own-note" aria-live="polite">
      {laborKopecks && !invalid
        ? t("VisitWorks.materials") + formatWrappableKopecks(materialsKopecks)
        : t("VisitWorks.weDeductLabourFromTheTotalAndRecord")}
    </p>
    {bmwClub && manageCar && club.isPending && <p className="own-note" role="status">{t("VisitWorks.checkingBMWClubMembership")}</p>}
    {bmwClub && manageCar && club.isError && <p className="own-note">
      {t("VisitWorks.bmwClubIsUnavailableYouCanSaveThe")}{" "}
      <button type="button" onClick={() => void club.refetch()}>{t("VisitWorks.retryRequest")}</button>
    </p>}
    {bmwClub && manageCar && club.isSuccess && !enrolled && <p className="own-note">
      {t("VisitWorks.weLlSaveTheBreakdownInYourGarage")}
    </p>}
    {(enrolled || share) && <>
      <label>
        <input type="checkbox" checked={share} disabled={!share && (!ready || duplicate)}
          ref={node => { node?.setCustomValidity(warning); }}
          onChange={event => onChange({ ...value, share: event.target.checked })} />
        {t("VisitWorks.shareThisJobSPriceWithBMWClub")}
      </label>
      {warning && <p className="own-error" role="alert">{warning}</p>}
      <p className="own-note">{duplicate
        ? t("VisitWorks.youCanShareOnePricePerJobType")
        : t("VisitWorks.weUseThePriceOfThisJobAnd")}</p>
    </>}
    <button type="button" onClick={() => onChange()}>{t("VisitWorks.removeBreakdown")}</button>
  </div>;
}

function Zone({ zone, part, onChange }: {
  zone?: ServiceZone; part?: boolean; onChange: (zone: ServiceZone | "") => void;
}) {
  return <label>{part ? t("VisitWorks.partSystem") : t("VisitWorks.carSystem")}
    <select required={part} value={zone ?? ""} onChange={e => onChange(e.target.value as ServiceZone | "")}>
      <option value="" disabled={part}>{part ? t("VisitWorks.chooseSystem") : t("VisitWorks.noLink")}</option>
      {zoneIds.map(id => <option key={id} value={id}>{zoneNames[id]}</option>)}
    </select>
  </label>;
}

function VisitParts({ parts, zone, positions, onChange }: {
  parts: VisitPart[]; zone?: ServiceZone; positions: InstalledPart[]; onChange: (parts: VisitPart[]) => void;
}) {
  return <>
    {parts.map((part, i) => {
      const change = (patch: Partial<VisitPart>) => onChange(replace(parts, i, patch));
      return <div key={i} className="own-stack">
        <div className="own-row">
          <strong>{t("VisitWorks.part")} {i + 1}</strong>
          <button type="button" onClick={() => onChange(parts.filter((_, j) => i !== j))}>{t("VisitWorks.removePart")}</button>
        </div>
        {!!positions.length && <label>{t("VisitWorks.positionFromHistory")}
          <select value="" onChange={e => {
            const selected = positions.find(p => p.id === e.target.value);
            if (selected) change({ name: selected.name, zone: selected.zone, side: selected.side, axle: selected.axle });
          }}>
            <option value="">{t("VisitWorks.choosePositionAndSystem")}</option>
            {positions.map(p => <option key={p.id} value={p.id}>{zoneNames[p.zone]} · {partPositionLabel(p)}</option>)}
          </select>
        </label>}
        <Zone part zone={part.zone} onChange={next => { if (next) change({ zone: next }); }} />
        <label>{t("VisitWorks.partAndPosition")}
          <input required pattern=".*\S.*" maxLength={120} value={part.name}
            ref={node => { node?.setCustomValidity(part.name.length > 120 ? t("VisitWorks.shortenTheNameTo120Characters") : ""); }}
            placeholder={t("VisitWorks.frontBrakePads")} onChange={e => change({ name: e.target.value })} />
        </label>
        <PartPositionFields value={part} onChange={change} />
        <label>{t("VisitWorks.manufacturer")}
          <input maxLength={80} value={part.manufacturer ?? ""} placeholder={t("VisitWorks.optional")}
            onChange={e => change({ manufacturer: e.target.value || undefined, purchaseUrl: "" })} />
        </label>
        <label>{t("VisitWorks.partNumber")}
          <input required pattern=".*\S.*" maxLength={80} value={part.sku}
            placeholder={t("VisitWorks.partCode")} onChange={e => change({ sku: e.target.value, purchaseUrl: "" })} />
        </label>
        <NumberField label={ledgerLabel(t("VisitWorks.partPrice"))} value={part.amountKopecks} onChange={amountKopecks => change({ amountKopecks })} />
        <label>{t("VisitWorks.productLink")}
          <input type="url" placeholder={t("VisitWorks.optional")} maxLength={2048} value={part.purchaseUrl}
            onChange={e => change({ purchaseUrl: e.target.value })} />
        </label>
      </div>;
    })}
    {parts.length < 100 && <button type="button" onClick={() => onChange([...parts,
      { zone: zone ?? "" as ServiceZone, name: "", sku: "", amountKopecks: null, purchaseUrl: "" },
    ])}>{t("VisitWorks.addPart")}</button>}
  </>;
}

function VisitSupplies({ stock, uses, onChange }: {
  stock: Supply[]; uses: SupplyUse[]; onChange: (uses: SupplyUse[]) => void;
}) {
  const choices = stock.filter(lot => lot.quantity > 0 && !uses.some(use => use.supplyId === lot.id));
  return <>
    {uses.map(({ supplyId, quantity }, i) => {
      const lot = stock.find(lot => lot.id === supplyId);
      return <div key={supplyId} className="own-stack">
        {lot
          ? <NumberField supply={lot} value={quantity}
            label={lot.name + " · " + SUPPLY_LOCATIONS[lot.location] + t("VisitWorks.available") + formatSupplyQuantity(lot)}
            onChange={qty => onChange(replace(uses, i, { quantity: qty ?? 0 }))} />
          : <label className="own-error">{t("VisitWorks.stockItemUnavailable")}
            <select required value="" onChange={() => {}}><option value="">{t("VisitWorks.removeStockDeduction")}</option></select>
          </label>}
        <button type="button" onClick={() => onChange(uses.filter(use => use.supplyId !== supplyId))}>{t("VisitWorks.removeStockDeduction2")}</button>
      </div>;
    })}
    {!!choices.length && uses.length < 100 && <label>{t("VisitWorks.deductFromStock")}
      <select value="" onChange={e => {
        const lot = choices.find(lot => lot.id === Number(e.target.value));
        if (lot) onChange([...uses, { supplyId: lot.id, quantity: lot.unit === "ml" ? lot.quantity : 1 }]);
      }}>
        <option value="">{t("VisitWorks.chooseStockItem")}</option>
        {choices.map(lot => <option key={lot.id} value={lot.id}>
          {lot.name} · {formatSupplyQuantity(lot)} · {SUPPLY_LOCATIONS[lot.location]} · {formatDateRu(lot.purchaseDate, 0)}
        </option>)}
      </select>
    </label>}
  </>;
}

export function VisitWorks({ works, existingLogs, onChange }: {
  works: WorkOrderLine[]; existingLogs?: ServiceMapLog[]; onChange: (works: WorkOrderLine[]) => void;
}) {
  const { calendar, open, parts, items, issues, history } = useVisitTargets();
  const stock = useSuppliesQuery();
  const map = useServiceMapQuery();
  const { manageCar } = useGarageAccess();
  const { bmwClub } = useModuleFeatures();
  const club = useBmwClubQuery(bmwClub && manageCar && works.some(work => !!work.priceBreakdown));
  const supplement = works.some(work => work.serviceLogId != null);
  const positions = useMemo(() => partHistories(history ?? [], null).map(row => row.current), [history]);
  const queries = [[t("VisitWorks.maintenancePlan"), calendar], [t("VisitWorks.issues"), open], [t("VisitWorks.inventory"), stock], [t("VisitWorks.partNumbers"), parts]] as const;
  return <div className="own-stack">
    <h3>{t("VisitWorks.completedJobs")}</h3>
    <p className="own-note">{supplement
      ? t("VisitWorks.theBotHasAlreadyLoggedTheseJobsAnd")
      : t("VisitWorks.reviewTheLinesBeforeSavingToTheLogbook")}</p>
    {queries.map(([name, query]) => query.isError && <div key={name} className="own-row" role="alert">
      <span className="own-error">{name} {t("VisitWorks.couldNotLoad")}</span>
      <button type="button" onClick={() => void query.refetch()}>{t("VisitWorks.retry")}</button>
    </div>)}
    {works.map((work, index) => {
      const recorded = work.serviceLogId != null;
      const log = existingLogs?.find(entry => entry.id === work.serviceLogId);
      const title = log?.title ?? work.title;
      const amount = recorded ? log?.amountKopecks : work.amountKopecks;
      const maintenanceId = recorded ? log?.maintenanceItemId : work.maintenanceItemId;
      const zone = recorded
        ? map.data?.assignments.find(entry => entry.target === "log" && entry.id === work.serviceLogId)?.zones[0]
        : work.zones?.[0];
      const change = (patch: Partial<WorkOrderLine>) => onChange(replace(works, index, patch));
      const others = works.filter((_, i) => i !== index);
      const linked = issues.find(issue => issue.id === work.issueId)?.maintenanceItemId;
      const availableItems = items.filter(item => (!linked || linked === item.id)
        && !others.some(other => other.maintenanceItemId === item.id));
      const availableIssues = issues.filter(issue => (!maintenanceId || !issue.maintenanceItemId
        || issue.maintenanceItemId === maintenanceId) && !others.some(other => other.issueId === issue.id));
      const match = linked ?? suggestWork(title, availableItems);
      const issueMatch = suggestWork(title, availableIssues);
      const item = availableItems.find(item => item.id === maintenanceId);
      const issue = availableIssues.find(issue => issue.id === work.issueId);
      return <WorkDetails key={recorded ? "log-" + work.serviceLogId : index} expanded={index === 0 || !title}>
        <summary>{index + 1}. {title || t("VisitWorks.newJob")}
          {!!amount && " · " + formatWrappableKopecks(amount)}
          <span className="own-note">{[
            item && (recorded
              ? t("VisitWorks.maintenanceTitle", { title: item.title })
              : t("VisitWorks.updateMaintenanceTitle", { title: item.title })),
            issue && t("VisitWorks.closeIssueTitle", { title: issue.title }),
            bmwClub && work.priceBreakdown?.share && t("VisitWorks.bmwClubPrice"),
            work.parts?.length && t("VisitWorks.parts") + work.parts.length, work.supplies?.length && t("VisitWorks.stockDeductions") + work.supplies.length,
          ].filter(Boolean).map(label => " · " + label)}</span>
        </summary>
        <div className="own-stack">
          {!recorded && <>
            <label>{t("VisitWorks.jobName")}
              <input required pattern=".*\S.*" maxLength={120} value={work.title} placeholder={t("VisitWorks.oilChange")}
                ref={node => { node?.setCustomValidity(work.title.length > 120 ? t("VisitWorks.shortenTheNameTo120Characters") : ""); }}
                onChange={e => change({ title: e.target.value, priceBreakdown: work.priceBreakdown &&
                  splitPrice(amount ?? 0, "", work.priceBreakdown.laborKopecks) })} />
            </label>
            <NumberField label={ledgerLabel(t("VisitWorks.jobCostIncludingParts"))} value={work.amountKopecks} required={!!work.priceBreakdown}
              onChange={amountKopecks => change({ amountKopecks, priceBreakdown: work.priceBreakdown &&
                splitPrice(amountKopecks ?? 0, work.priceBreakdown.operation, work.priceBreakdown.laborKopecks) })} />
          </>}
          <OperationPrice title={title} amount={amount ?? 0} value={work.priceBreakdown} parts={work.parts} club={club} bmwClub={bmwClub}
            duplicate={others.some(other => other.priceBreakdown?.share && other.priceBreakdown.operation === work.priceBreakdown?.operation)}
            onChange={priceBreakdown => change({ priceBreakdown })} />
          {!recorded && <>
            <Zone zone={zone} onChange={zone => change({ zones: zone ? [zone] : undefined })} />
            <LinkTarget label={t("VisitWorks.updateMaintenanceDueDate")} empty={t("VisitWorks.leaveUnchanged")} targets={availableItems}
              value={work.maintenanceItemId} match={match} linked={!!linked}
              onChange={maintenanceItemId => change({ maintenanceItemId })} />
          </>}
          <LinkTarget label={t("VisitWorks.closeIssue")} empty={t("VisitWorks.leaveOpen")} targets={availableIssues}
            value={work.issueId} match={issueMatch} onChange={issueId => change({ issueId })} />
          {history && <VisitParts parts={work.parts ?? []} zone={zone} positions={positions}
            onChange={parts => change({ parts, priceBreakdown: work.priceBreakdown && { ...work.priceBreakdown, share: false } })} />}
          <VisitSupplies uses={work.supplies ?? []} stock={stockForWork(stock.data?.items ?? [], works, index)}
            onChange={supplies => change({ supplies })} />
          {!supplement && works.length > 1 && <button type="button" className="own-danger"
            onClick={() => onChange(others)}>{t("VisitWorks.removeJob")}</button>}
        </div>
      </WorkDetails>;
    })}
    {!supplement && works.length < 100 && <button type="button" onClick={() => onChange([...works, { title: "" }])}>{t("VisitWorks.addJob")}</button>}
  </div>;
}
