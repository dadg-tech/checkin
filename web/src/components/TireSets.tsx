import { ChoiceGroup } from "../ui/ChoiceGroup.tsx";
import { t } from "../lib/i18n.ts";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import type { CarResponse, TireChangeover, TireSeason, TireSet } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, isValidIsoDate, todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatKopecks, formatOdometerKm, parseOdometerKm } from "../lib/money.ts";
import { useExpensesQuery, useSaveTiresMutation, useTiresQuery } from "../lib/queries.ts";
import { buildKolesaDaromTireUrl, parseTireSizes } from "../lib/shop-links.ts";
import { PartsAppLink, ShopLink } from "./ShopLinks.tsx";
import { matchesTirePurchase, tireSetUsage } from "../lib/tires.ts";
import { Icon } from "../ui/Icon.tsx";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";
import { MaintenanceField, MaintenanceFormSheet, DistanceInput, MaintenanceInput } from "./MaintenanceFormSheet.tsx";
import { SelectField } from "./SelectField.tsx";
import "./TireSets.css";

const DatePicker = lazy(() => import("../ui/DatePicker.tsx"));

const seasonLabels: Record<TireSeason, string> = { summer: t("TireSets.summer"), winter: t("TireSets.winter") };
const seasonOptions: readonly { value: TireSeason; label: string }[] = [
  { value: "summer", label: seasonLabels.summer },
  { value: "winter", label: seasonLabels.winter },
];

type TireEditor =
  | { kind: "set"; set: TireSet }
  | { kind: "changeover"; change?: TireChangeover };

export function TireSets({ car, isOffline, shop, focusHeading, onFocused }: {
  car: CarResponse; isOffline: boolean; shop?: { cpaTemplate?: string }; focusHeading?: boolean; onFocused?: () => void;
}) {
  const query = useTiresQuery();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!focusHeading || !heading.current) return;
    heading.current.focus({ preventScroll: true });
    heading.current.scrollIntoView({ block: "start" });
    onFocused?.();
  }, [focusHeading, onFocused]);
  const { manageCar } = useGarageAccess();
  const disabled = isOffline || !manageCar;
  const [editor, setEditor] = useState<TireEditor | null>(null);
  const data = query.data;
  const latest = data?.changeovers[0];
  const firstInstallation = data && manageCar && !latest &&
    (shop || !data.sets.some(set => set.model || set.size || set.storageLocation));

  return (
    <section className="section-block tire-sets" aria-labelledby="tires-heading">
      <div className="section-head flex items-center justify-between gap-2 flex-wrap">
        <h2 ref={heading} tabIndex={-1} className="section-title" id="tires-heading">{t("TireSets.seasonalTires")}</h2>
        {!firstInstallation && <button type="button" className="section-action" disabled={!data || disabled}
          onClick={() => setEditor({ kind: "changeover" })}>
          {t("TireSets.recordChange")}
        </button>}
      </div>
      {firstInstallation
        ? <TireChangeoverEditor key={car.id} inline carKm={car.odometerKm} isOffline={isOffline} renderSets={renderSets} />
        : renderSets()}
      {data && (latest ? (
        <details className="ios-group tire-history">
          <summary>{t("TireSets.tireChangeHistory")}</summary>
          <ol aria-label={t("TireSets.tireChanges")}>
            {data.changeovers.map((change) => (
              <li key={change.id}>
                <button type="button" className="ios-row tire-history-row" disabled={disabled}
                  onClick={() => setEditor({ kind: "changeover", change })}>
                  <span><strong>{seasonLabels[change.season]}</strong><br />
                    <time dateTime={change.date}>{formatDateRu(change.date, 0)}</time>
                  </span>
                  <span className="tnum">{formatOdometerKm(change.odometerKm)}</span>
                  <span className="chevron" aria-hidden="true"><Icon name="next" size={12} weight="bold" /></span>
                </button>
              </li>
            ))}
          </ol>
        </details>
      ) : !firstInstallation && <p className="tire-empty-note">{t("TireSets.mileageStartsFromTheFirstRecordedInstallation")}</p>)}
      {editor?.kind === "set" && <TireSetEditor set={editor.set} isOffline={isOffline} onClose={() => setEditor(null)}
        otherPurchase={data?.sets.find(set => set.season !== editor.set.season)?.purchaseExpenseId} />}
      {editor?.kind === "changeover" && (
        <TireChangeoverEditor
          change={editor.change}
          latest={latest}
          carKm={car.odometerKm}
          isOffline={isOffline}
          onClose={() => setEditor(null)}
        />
      )}
    </section>
  );

  function renderSets(draft?: TireSeason) {
    return (
      <div className="ios-group" role="group" aria-label={t("TireSets.tireSets")}>
        {data?.sets.map((set) => {
          const { active, mileageKm } = tireSetUsage(set, data.changeovers, car);
          const description = [set.model, set.size].filter(Boolean).join(" · ");
          const empty = !active && !description && !set.purchaseDate && !set.storageLocation && !set.lifespanKm;
          const sizes = parseTireSizes(set.size);
          const wear = set.lifespanKm && mileageKm !== null ? Math.max(0, mileageKm / set.lifespanKm) : null;
          const needsReplacement = wear !== null && wear >= 0.85;
          return (
            <div className="tire-set-group" key={set.season}>
              <button type="button" className="ios-row tire-set-row"
                disabled={disabled} onClick={() => setEditor({ kind: "set", set })}>
                <span className="season-icon" data-season={set.season}>
                  <Icon name={set.season === "summer" ? "sun" : "snow"} size={22} />
                </span>
                <span className="tire-set-description grid min-w-0 wrap-anywhere">
                  <strong>{seasonLabels[set.season]}</strong>
                  {description && <span>{description}</span>}
                  {set.purchaseDate && <span>{t("TireSets.purchased")} {formatDateRu(set.purchaseDate, 0)}</span>}
                  {set.lifespanKm && <span>{t("TireSets.lifespan")} {formatOdometerKm(set.lifespanKm)}</span>}
                  {set.storageLocation && <span>{t("TireSets.storedAt")} {set.storageLocation}</span>}
                  {active && latest && <span>{t("TireSets.installedAt")} {formatOdometerKm(latest.odometerKm)}</span>}
                </span>
                <span className="tire-set-usage">
                  {active && <span className="tire-set-active">{t("TireSets.onCar")}</span>}
                  {mileageKm === null
                    ? <span>{draft === set.season ? t("TireSets.notSaved") : !empty ? t("TireSets.mileageUnknown")
                      : disabled ? t("TireSets.noDetailsProvided") : t("TireSets.addDetails")}</span>
                    : <strong className="tnum">{formatOdometerKm(mileageKm)}</strong>}
                </span>
                <span className="chevron" aria-hidden="true"><Icon name="next" size={12} weight="bold" /></span>
              </button>
              {shop ? <div className="parts-tire-shopping flex flex-wrap items-center gap-2 [&_a]:inline-flex [&_a]:min-h-tap [&_a]:items-center">
                {wear !== null && <div className="flex basis-full flex-wrap items-center gap-2 text-secondary text-[length:var(--text-meta)]">
                  <span>{t("TireSets.lifeUsed")} {Math.round(wear * 100)}%</span>
                  <progress className="min-w-[4rem] flex-1 accent-content" aria-label={t("TireSets.tireLifeUsed")} value={Math.min(1, wear)} max={1} />
                  {needsReplacement && <strong className="parts-badge">{t("TireSets.replaceSoon")}</strong>}
                </div>}
                {sizes.map((size, index) => <ShopLink key={index}
                  href={buildKolesaDaromTireUrl(size, set.season, shop.cpaTemplate)}>
                  {size.axle ? t(`${size.axle === "front" ? "Перед" : "Зад"} ${size.label}`, `${size.axle === "front" ? "Front" : "Rear"} ${size.label}`) : t("TireSets.findLabelAtKolesaDarom", { label: size.label })} ↗
                </ShopLink>)}
              </div> : (sizes.length > 0 || needsReplacement) && (
                <div className="tire-shop-bridge"><PartsAppLink carId={car.id} tab="tires">{t("TireSets.findAtKolesaDarom")}</PartsAppLink></div>
              )}
            </div>
          );
        })}
        {query.isError && (
          <div className="empty-state">
            <div className="empty-state-sub">{getErrorMessage(query.error)}</div>
            <button type="button" className="empty-cta" onClick={() => void query.refetch()}>{t("TireSets.retry")}</button>
          </div>
        )}
        {!data && !query.isError && (
          <div className="empty-state">
            <div className="empty-state-sub" role="status">{isOffline || query.isPaused ? t("TireSets.tiresUnavailableOffline") : t("TireSets.loadingTireSets")}</div>
          </div>
        )}
      </div>
    );
  }
}

function TireSetEditor({ set, otherPurchase, isOffline, onClose }: {
  set: TireSet;
  otherPurchase?: number | null;
  isOffline: boolean;
  onClose: () => void;
}) {
  const save = useSaveTiresMutation();
  const { userId, manageCar } = useGarageAccess();
  const [purchaseExpenseId, selectPurchase] = useState(set.purchaseExpenseId ?? null);
  const { control, register, handleSubmit, formState: { errors, isSubmitting, isDirty } } = useForm({
    defaultValues: {
      model: set.model,
      size: set.size,
      purchaseDate: set.purchaseDate ?? "",
      lifespanKm: String(set.lifespanKm ?? 40_000),
      storageLocation: set.storageLocation,
    },
  });
  const blocked = isOffline || !manageCar;
  const { requestClose, discardDialog } = useDiscardChanges({
    dirty: isDirty || purchaseExpenseId !== (set.purchaseExpenseId ?? null),
    busy: isSubmitting,
    onClose,
  });
  const date = useWatch({ control, name: "purchaseDate" });
  const validDate = isValidIsoDate(date);
  const expenses = useExpensesQuery(date.slice(0, 7), validDate);
  const purchases = expenses.data?.items.filter(item => matchesTirePurchase(item, date, userId, otherPurchase)) ?? [];
  const offline = expenses.isPaused || isOffline;
  const emptyOption = !validDate ? t("TireSets.enterThePurchaseDate")
    : purchases.length || purchaseExpenseId ? t("TireSets.ignoreWear")
    : offline ? t("TireSets.expensesOffline")
    : expenses.isError ? t("TireSets.couldNotLoadExpenses")
    : expenses.isPending || expenses.isPlaceholderData ? t("TireSets.loadingExpenses") : t("TireSets.noMatchingExpenses");

  return (
    <MaintenanceFormSheet title={t("TireSets.valueTires", { value: seasonLabels[set.season] })} busy={isSubmitting}
      error={save.error} saveDisabled={blocked} onClose={requestClose} onSubmit={handleSubmit(async (values) => {
        if (blocked) return;
        await save.mutateAsync({
          season: set.season,
          details: {
            ...values, purchaseDate: values.purchaseDate || null, purchaseExpenseId,
            lifespanKm: purchaseExpenseId ? parseOdometerKm(values.lifespanKm) : null,
          },
        }).then(onClose, () => undefined);
      })}>
      {isOffline && <p className="maintenance-note" role="status">{t("api.youReOfflineCheckYourConnectionAndTry")}</p>}
      <fieldset className="form-group maintenance-fields" disabled={isSubmitting}>
        <MaintenanceInput label={t("TireSets.model")} maxLength={120} registration={register("model")} />
        <MaintenanceInput label={t("TireSets.size")} maxLength={80} registration={register("size")} />
        <MaintenanceInput label={t("TireSets.purchaseDate")} type="date" error={errors.purchaseDate?.message}
          registration={register("purchaseDate", {
            validate: (date) => !date || isValidIsoDate(date) || t("TireSets.enterThePurchaseDate2"),
            onChange: () => selectPurchase(null),
          })} />
        <MaintenanceInput label={t("TireSets.storageLocation")} maxLength={160} registration={register("storageLocation")} />
      </fieldset>
      <fieldset className="form-group maintenance-fields" disabled={isSubmitting}>
        <MaintenanceField label={t("TireSets.tireExpense")}>
          {(attrs) => (
            <select {...attrs} value={purchaseExpenseId ?? ""} disabled={!purchases.length && !purchaseExpenseId}
              onChange={event => selectPurchase(Number(event.target.value) || null)}>
              <option value="">{emptyOption}</option>
              {purchaseExpenseId && !purchases.some(item => item.id === purchaseExpenseId) &&
                <option value={purchaseExpenseId}>{t("TireSets.selectedExpense")}</option>}
              {purchases.map(item => (
                <option key={item.id} value={item.id}>
                  {formatKopecks(item.amountKopecks)} · {item.comment || getCategoryMeta(item.category).label}
                </option>
              ))}
            </select>
          )}
        </MaintenanceField>
        {purchaseExpenseId && (
          <DistanceInput label={t("TireSets.setLifespanKm")} inputMode="numeric" error={errors.lifespanKm?.message}
            control={control} name="lifespanKm" rules={{
              validate: km => parseOdometerKm(km) !== null || t("TireSets.enterTheLifespanFrom1To9999"),
            }} />
        )}
        {offline && validDate && !isOffline && <p className="maintenance-note" role="status">{t("App.waitingForConnection")}</p>}
        {expenses.isError && validDate && !offline && (
          <p className="maintenance-note" role="status">{t("TireSets.couldNotLoadExpenses")}{" "}
            <button type="button" className="section-action" onClick={() => void expenses.refetch()}>{t("TireSets.retry")}</button>
          </p>
        )}
        <p className="maintenance-note">
          {purchaseExpenseId ? t("TireSets.ownershipCostsSpreadTheTirePriceAcrossThe")
            : t("TireSets.toTrackWearSelectASeparateServiceOr")}
        </p>
      </fieldset>
      {discardDialog}
    </MaintenanceFormSheet>
  );
}

function TireChangeoverEditor({ change, inline, latest, carKm, isOffline, onClose, renderSets }: {
  change?: TireChangeover;
  latest?: TireChangeover;
  carKm: number;
  isOffline: boolean;
} & (
  | { inline: true; onClose?: never; renderSets: (draft?: TireSeason) => ReactNode }
  | { inline?: false; onClose: () => void; renderSets?: never }
)) {
  const save = useSaveTiresMutation();
  const { manageCar } = useGarageAccess();
  const blocked = isOffline || !manageCar;
  const initialKm = change?.odometerKm ?? Math.max(carKm, latest?.odometerKm ?? 0);
  const { control, handleSubmit, setError, formState: { errors, isSubmitting, isDirty } } = useForm({
    defaultValues: {
      season: inline ? undefined : change?.season ?? (latest?.season === "summer" ? "winter" : "summer"),
      date: change?.date ?? todayIso(),
      odometerKm: initialKm > 0 ? String(initialKm) : "",
    },
  });
  const { requestClose, discardDialog } = useDiscardChanges({
    open: !inline, dirty: isDirty, busy: isSubmitting, onClose: () => onClose?.(),
  });
  const field = save.error instanceof ApiError ? save.error.field : undefined;
  const fieldError = field === "odometerKm" || field === "date" || field === "season";

  const season = useWatch({ control, name: "season" });
  const reading = useWatch({ control, name: "odometerKm" });
  const startKm = parseOdometerKm(reading);
  const submit = handleSubmit(async ({ season, date, odometerKm }) => {
    if (!season || isSubmitting || blocked) return;
    try {
      await save.mutateAsync({ id: change?.id, changeover: { season, date, odometerKm: Number(odometerKm) } });
      onClose?.();
    } catch (err) {
      const name = err instanceof ApiError ? err.field : undefined;
      if (name === "odometerKm" || name === "date" || name === "season") {
        setError(name, { message: getErrorMessage(err) });
      }
    }
  });
  const fields = (
      <fieldset className="form-group maintenance-fields" disabled={isSubmitting}>
        {inline ? <Controller control={control} name="season" render={({ field }) => (
          <ChoiceGroup className="tire-quick-actions flex flex-wrap gap-2" buttonClassName="tire-quick-btn" label={t("TireSets.installedSet")}
            choices={seasonOptions.map(item => item.value)} value={field.value ?? null} onChange={field.onChange}>
            {season => <><Icon name={season === "summer" ? "sun" : "snow"} size={18} />{seasonLabels[season]}</>}
          </ChoiceGroup>
        )} /> : <MaintenanceField label={t("TireSets.installedSet")} error={errors.season?.message}>
          {(attributes, labelId) => (
            <Controller
              control={control}
              name="season"
              render={({ field }) => (
                <SelectField
                  {...attributes}
                  labelId={labelId}
                  options={seasonOptions}
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  triggerRef={field.ref}
                />
              )}
            />
          )}
        </MaintenanceField>}
        <MaintenanceField label={t("TireSets.changeDate")} error={errors.date?.message}>
          {(attributes, labelId) => (
            <Controller
              control={control}
              name="date"
              rules={{
                validate: (date) => (isValidIsoDate(date) && date <= todayIso()) || t("TireSets.chooseTodayOrAnEarlierDate"),
              }}
              render={({ field }) => (
                <Suspense fallback={<div aria-busy="true" style={{ minHeight: "var(--tap-size)" }} />}>
                  <DatePicker
                    {...attributes}
                    labelId={labelId}
                    value={field.value}
                    onChange={field.onChange}
                    onBlur={field.onBlur}
                    fieldRef={field.ref}
                    max={todayIso()}
                  />
                </Suspense>
              )}
            />
          )}
        </MaintenanceField>
        <DistanceInput label={t("TireSets.odometerKm")} groupKilometers inputMode="numeric" error={errors.odometerKm?.message}
          control={control} name="odometerKm" rules={{
            validate: (km) => (/^\d{1,7}$/.test(km?.trim() ?? "") && Number(km) > 0) || t("TireSets.enterAWholeNumberFrom1To9"),
          }} />
      </fieldset>
  );
  const offlineNote = isOffline && <p className="maintenance-note" role="status">{t("api.youReOfflineCheckYourConnectionAndTry")}</p>;
  if (inline) return <>
    <form className="ios-group tire-quick-prompt" noValidate onSubmit={submit}>
      <div className="tire-quick-copy">
        <strong>{t("TireSets.whichTiresAreOnYourCar")}</strong>
        <span aria-live="polite">{season && startKm
          ? <>{t("TireSets.trackingFrom")} {formatOdometerKm(startKm)}</>
          : t("TireSets.mileageStartsFromTheFirstRecordedInstallation")}</span>
      </div>
      {fields}
      {offlineNote}
      {errors.season && <span role="alert">{errors.season.message}</span>}
      {save.error && !fieldError && <span role="alert">{getErrorMessage(save.error)}</span>}
      <button className="tire-quick-btn" type="submit" disabled={!season || isSubmitting || blocked}>
        {t("TireSets.saveInstallation")}
      </button>
    </form>
    {renderSets(season)}
  </>;
  return (
    <MaintenanceFormSheet title={change ? t("TireSets.editTireChange") : t("TireSets.recordTireChange")}
      busy={isSubmitting} error={fieldError ? null : save.error} saveDisabled={blocked} onClose={requestClose} onSubmit={submit}>
      {fields}
      {offlineNote}
      {discardDialog}
    </MaintenanceFormSheet>
  );
}
