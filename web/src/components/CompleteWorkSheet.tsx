import "../styles/records.css";
import "../styles/secondary.css";
import { Icon } from "../ui/Icon.tsx";
import { ledgerLabel } from "../lib/money.ts";
import { t } from "../lib/i18n.ts";
import { useRef, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm, useWatch } from "react-hook-form";
import type { z } from "zod";
import type { CarIssue, MaintenanceItem, Supply, SupplyUse } from "@shared/types";
import { ApiError, getErrorMessage, isRetryableWriteError } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { CATEGORIES } from "../lib/categories.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { completeWorkSchema, nextMaintenanceDate } from "../lib/maintenance.ts";
import { formatKopecks, formatOdometerKm, kopecksToInputString, parseOdometerKm, parseRublesToKopecks } from "../lib/money.ts";
import { queryKeys, useCompleteMaintenanceItemMutation, useResolveIssueMutation, useSuppliesQuery } from "../lib/queries.ts";
import { buildPlanCandidateFromSupply, inferZoneFromWork, matchSuppliesForWork, missingConsumablesForWork } from "../lib/supply-match.ts";
import { formatSupplyQuantity, parseSupplyQuantity, SUPPLY_LOCATIONS, supplyQuantityInput } from "../lib/supplies.ts";
import { MaintenanceField, MaintenanceFormSheet, DistanceInput, MaintenanceInput } from "./MaintenanceFormSheet.tsx";
import { needsReceiptSplit, ReceiptFilePicker, useReceiptFile } from "./ReceiptFilePicker.tsx";
import { WorkPaymentField } from "./WorkPaymentField.tsx";

type WorkForm = z.input<typeof completeWorkSchema>;
type WorkValues = z.output<typeof completeWorkSchema>;
type WorkSubmission = { values: WorkValues; file: File | null; supplies: SupplyUse[]; expenseId?: number; idempotencyKey: string };
type SelectedSupply = { supply: Supply; input: string };

export type WorkTarget =
  | { kind: "maintenance"; item: MaintenanceItem }
  | { kind: "issue"; issue: CarIssue };

interface CompleteWorkSheetProps {
  target: WorkTarget;
  idempotencyKey: string;
  carOdometerKm: number;
  items: MaintenanceItem[];
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function CompleteWorkSheet({
  target,
  idempotencyKey,
  carOdometerKm,
  items,
  onClose,
  onSaved,
}: CompleteWorkSheetProps) {
  const { canChangeRecord, canCompleteMaintenance, manageCar } = useGarageAccess();
  const { api, key } = useCarScope();
  const client = useQueryClient();
  const planRequests = useRef(new Map<string, string>());
  const [planStates, setPlanStates] = useState<Record<string, { status: "pending" | "saved" | "error"; message?: string }>>({});
  const workTitle = target.kind === "maintenance" ? target.item.title : target.issue.title;
  const item = target.kind === "maintenance" ? target.item : null;
  const linkedId = target.kind === "issue" ? target.issue.maintenanceItemId : null;
  const hasUnloadedLink = linkedId !== null && !items.some(({ id }) => id === linkedId);
  const complete = useCompleteMaintenanceItemMutation();
  const resolve = useResolveIssueMutation();
  const [selected, setSelected] = useState<SelectedSupply[]>([]);
  const [expenseId, setExpenseId] = useState<number>();
  const receipt = useReceiptFile();
  const readingReceipt = receipt.status.kind === "reading";
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState<WorkSubmission | null>(null);
  const submitting = useRef(false);
  const { control, register, getValues, setValue, clearErrors, handleSubmit, formState: { errors, dirtyFields, isSubmitting, isDirty } } =
    useForm<WorkForm, unknown, WorkValues>({
      resolver: zodResolver(completeWorkSchema),
      defaultValues: {
        doneDate: todayIso(),
        odometerKm: carOdometerKm > 0 ? carOdometerKm : "",
        costRubles: "",
        expenseCategory: item?.kind === "document" ? "insurance" : "service",
        comment: "",
        nextDueDate: "",
        nextDueOdometerKm: "",
        maintenanceItemId: linkedId ?? "",
        createInterval: false,
        intervalMonths: "",
        intervalKm: "",
      },
    });
  const [doneDate, enteredKm, nextDueDate, nextDueOdometerKm, createInterval, maintenanceItemId] = useWatch({
    control,
    name: ["doneDate", "odometerKm", "nextDueDate", "nextDueOdometerKm", "createInterval", "maintenanceItemId"],
  });
  const costRubles = useWatch({ control, name: "costRubles" });
  const showCategory = target.kind !== "issue" || (parseRublesToKopecks(costRubles ?? "") ?? 0) > 0;
  const busy = isSubmitting || complete.isPending || resolve.isPending;
  const linkedItem = item ?? items.find((entry) => entry.id === Number(maintenanceItemId));
  const blockedLink = item ? !canCompleteMaintenance(item) : linkedItem && !canChangeRecord(linkedItem.createdBy);
  const canUseSupplies = manageCar && linkedItem?.kind !== "document";
  const stock = useSuppliesQuery(canUseSupplies);
  const available = stock.data?.items ?? [];
  const matches = matchSuppliesForWork(workTitle, available);
  const missingStock = canUseSupplies && stock.isSuccess ? missingConsumablesForWork(workTitle, available) : [];
  const choices = available.filter((lot) => !selected.some(({ supply }) => supply.id === lot.id));
  const suggested = matches.filter((supply) => choices.includes(supply));
  const rows = selected.map(({ supply, input }) => {
    const remaining = available.find((lot) => lot.id === supply.id)?.quantity ?? 0;
    const quantity = parseSupplyQuantity(input, supply.unit);
    let error: string | undefined;
    if (!canUseSupplies) error = t("CompleteWorkSheet.suppliesCannotBeUsedForDocuments");
    else if (quantity === null) error = supply.unit === "ml" ? t("CompleteWorkSheet.enterAVolumeInLiters") : t("CompleteWorkSheet.enterAWholeNumber");
    else if (quantity > remaining) error = t("CompleteWorkSheet.thereIsLessStockThanRequested");
    return { supply, input, remaining, quantity, error };
  });
  const invalidStock = rows.some(({ error }) => error);
  const baseKm = parseOdometerKm(String(enteredKm ?? "")) ?? carOdometerKm;
  const autoDate = item?.intervalMonths && !nextDueDate && doneDate ? nextMaintenanceDate(doneDate, item.intervalMonths) : null;
  const autoKm = item?.intervalKm && !nextDueOdometerKm && baseKm > 0 ? baseKm + item.intervalKm : null;
  const referenceYear = Number(todayIso().slice(0, 4));

  function selectSupply(supply: Supply) {
    const input = supply.unit === "ml" ? supplyQuantityInput(supply) : "1";
    setSelected((current) => current.some((row) => row.supply.id === supply.id)
      ? current
      : [...current, { supply, input }]);
  }

  async function addToPlan(rowKey: string, name: string) {
    if (planStates[rowKey]?.status === "saved" || planStates[rowKey]?.status === "pending") return;
    const requestId = planRequests.current.get(rowKey) ?? generateIdempotencyKey();
    planRequests.current.set(rowKey, requestId);
    setPlanStates((current) => ({ ...current, [rowKey]: { status: "pending" } }));
    try {
      const zone = inferZoneFromWork(name, inferZoneFromWork(workTitle));
      await api.savePartCandidate(requestId, buildPlanCandidateFromSupply(name, zone));
      setPlanStates((current) => ({ ...current, [rowKey]: { status: "saved" } }));
      void client.invalidateQueries({ queryKey: key(queryKeys.partsPlan) });
    } catch (error) {
      setPlanStates((current) => ({ ...current, [rowKey]: { status: "error", message: getErrorMessage(error) } }));
    }
  }

  function planAction(rowKey: string, name: string, showName = false) {
    const state = planStates[rowKey];
    return <div key={rowKey}>
      {showName && <p className="maintenance-note">{name} {t("CompleteWorkSheet.outOfStock")}</p>}
      <button className="maintenance-action" type="button" disabled={state?.status === "pending" || state?.status === "saved"}
        onClick={() => void addToPlan(rowKey, name)}>
        {state?.status === "saved" ? <><Icon name="check" size={16} /> {t("CompleteWorkSheet.onTheList")}</> : state?.status === "pending" ? t("CompleteWorkSheet.adding") : t("CompleteWorkSheet.addToShoppingList")}
      </button>
      {state?.message && <p className="maintenance-note" role="alert">{state.message}</p>}
    </div>;
  }

  function selectReceipt(file: File) {
    setError(null);
    const [cost, date] = getValues(["costRubles", "doneDate"]);
    void receipt.select(file, (fields) => {
      if (!expenseId && !needsReceiptSplit(fields) && fields.amountKopecks !== null && getValues("costRubles") === cost) {
        setValue("costRubles", kopecksToInputString(fields.amountKopecks), { shouldValidate: true, shouldDirty: true });
      }
      if (fields.date !== null && getValues("doneDate") === date) {
        setValue("doneDate", fields.date, { shouldValidate: true, shouldDirty: true });
      }
    });
  }

  async function save(submission: WorkSubmission) {
    if (submitting.current || readingReceipt || blockedLink) {
      return;
    }
    const { values, file, idempotencyKey } = submission;
    submitting.current = true;
    setError(null);
    const common = {
      doneDate: values.doneDate,
      odometerKm: values.odometerKm,
      ...(submission.expenseId
        ? { expenseId: submission.expenseId }
        : { amountKopecks: values.amountKopecks, expenseCategory: values.expenseCategory }),
      comment: values.comment,
      supplies: submission.supplies.length ? submission.supplies : undefined,
    };

    try {
      const result = target.kind === "maintenance"
        ? await complete.mutateAsync({
            id: target.item.id,
            idempotencyKey,
            body: { ...common, nextDueDate: values.nextDueDate, nextDueOdometerKm: values.nextDueOdometerKm },
            file,
          })
        : await resolve.mutateAsync({
            id: target.issue.id,
            idempotencyKey,
            body: {
              ...common,
              maintenanceItemId: values.maintenanceItemId,
              intervalMonths: values.intervalMonths ?? undefined,
              intervalKm: values.intervalKm ?? undefined,
            },
          });
      const savedMessage = target.kind === "maintenance" ? t("CompleteWorkSheet.workRecorded") : t("CompleteWorkSheet.issueClosed");
      onSaved(result.expense ? `${savedMessage} · ${formatKopecks(result.expense.amountKopecks)}` : savedMessage);
    } catch (err) {
      setError(err);
      if (submission.supplies.length && err instanceof ApiError && err.status < 500) void stock.refetch();
      // Without confirmation, replay exactly the same operation with the same key.
      setRetry(!(err instanceof ApiError) || isRetryableWriteError(err) ? submission : null);
    } finally {
      submitting.current = false;
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    if (retry) {
      event.preventDefault();
      void save(retry);
    } else if (invalidStock) {
      event.preventDefault();
    } else {
      const supplies = rows.flatMap(({ supply, quantity }) => quantity === null ? [] : [{ supplyId: supply.id, quantity }]);
      void handleSubmit((values) => save({
        values, file: receipt.file, supplies, expenseId, idempotencyKey: complete.isError || resolve.isError ? generateIdempotencyKey() : idempotencyKey,
      }))(event);
    }
  }

  function toggleInterval(checked: boolean) {
    setValue("createInterval", checked, { shouldDirty: true });
    if (checked) {
      setValue("maintenanceItemId", "");
    } else {
      setValue("intervalMonths", "");
      setValue("intervalKm", "");
    }
    clearErrors(["maintenanceItemId", "intervalMonths", "intervalKm"]);
  }

  return (
    <MaintenanceFormSheet
      title={item ? t("CompleteWorkSheet.recordWork") : t("CompleteWorkSheet.closeIssue")}
      busy={busy}
      dirty={isDirty || !!expenseId || selected.length > 0 || !!retry || !!receipt.file || readingReceipt || receipt.status.kind === "unverified"}
      error={error}
      saveLabel={retry ? t("CompleteWorkSheet.retry") : t("CompleteWorkSheet.save")}
      saveDisabled={readingReceipt || blockedLink || (!retry && invalidStock)}
      onClose={onClose}
      onSubmit={submit}
    >
      <div className="form-group maintenance-sheet-summary">
        {!item && <span className="maintenance-meta">{t("CompleteWorkSheet.savingClosesThisIssue")}</span>}
        <strong>{workTitle}</strong>
        {retry ? <span className="maintenance-meta">{t("CompleteWorkSheet.resubmitToConfirmThatThisRecordWasSaved")}</span> : null}
      </div>

      {item ? (
        <ReceiptFilePicker
          label={t("CompleteWorkSheet.workOrder")}
          receipt={receipt}
          disabled={busy || retry !== null}
          onSelect={selectReceipt}
        />
      ) : null}

      {selected.length > 0 || (canUseSupplies && (available.length > 0 || stock.isError || missingStock.length > 0)) ? (
        <fieldset className="form-group maintenance-fields" disabled={busy || retry !== null}>
          <legend>{t("CompleteWorkSheet.fromInventory")}</legend>
          {stock.isError ? (
            <div className="maintenance-query-state" role="status">
              {t("CompleteWorkSheet.couldNotUpdateStock")}
              <button className="section-action" type="button" onClick={() => void stock.refetch()}>{t("CompleteWorkSheet.retry")}</button>
            </div>
          ) : null}
          {canUseSupplies && suggested.length > 0 && (
            <div>
              <p className="maintenance-note">{t("CompleteWorkSheet.availableInInventory")}</p>
              <div className="maintenance-actions">
                {suggested.map((supply) => (
                  <button key={supply.id} type="button" className="maintenance-action" onClick={() => selectSupply(supply)}>
                    {supply.name} · {formatSupplyQuantity(supply)} · {SUPPLY_LOCATIONS[supply.location]}
                  </button>
                ))}
              </div>
            </div>
          )}
          {missingStock.map(({ type, name }) => planAction(type, name, type !== "work"))}
          {rows.map(({ supply, input, remaining, quantity, error }) => (
            <div key={supply.id}>
              <MaintenanceField
                label={t("CompleteWorkSheet.nameValueInStockFormatSupplyQuantity", { name: supply.name, value: SUPPLY_LOCATIONS[supply.location], formatSupplyQuantity: formatSupplyQuantity({ unit: supply.unit, quantity: remaining }) })}
                error={retry || busy ? undefined : error}
              >
                {(attributes) => (
                  <div className="supply-quantity grid gap-2 items-center">
                    <input {...attributes} value={input} inputMode={supply.unit === "ml" ? "decimal" : "numeric"}
                      onChange={(event) => setSelected(selected.map((row) =>
                        row.supply.id === supply.id ? { ...row, input: event.target.value } : row))}
                    />
                    <span>{supply.unit === "ml" ? t("CompleteWorkSheet.l") : t("CompleteWorkSheet.pcs")}</span>
                    <button className="maintenance-action" type="button" aria-label={t("CompleteWorkSheet.removeName", { name: supply.name })}
                      onClick={() => setSelected(selected.filter((row) => row.supply.id !== supply.id))}>{t("CompleteWorkSheet.remove")}</button>
                  </div>
                )}
              </MaintenanceField>
              {canUseSupplies && quantity !== null && quantity >= remaining && remaining > 0 &&
                planAction(String(supply.id), supply.name)}
            </div>
          ))}
          {canUseSupplies && choices.length ? (
            <MaintenanceField label={t("CompleteWorkSheet.useASupply")}>
              {(attributes) => (
                <select {...attributes} value="" onChange={(event) => {
                  const supply = choices.find((item) => item.id === Number(event.target.value));
                  if (supply) selectSupply(supply);
                }}>
                  <option value="">{selected.length ? t("CompleteWorkSheet.addAnother") : t("CompleteWorkSheet.selectFromInventory")}</option>
                  {choices.map((supply) => (
                    <option key={supply.id} value={supply.id}>
                      {supply.name} · {formatSupplyQuantity(supply)} · {SUPPLY_LOCATIONS[supply.location]} · {formatDateRu(supply.purchaseDate, referenceYear)}
                    </option>
                  ))}
                </select>
              )}
            </MaintenanceField>
          ) : null}
        </fieldset>
      ) : null}

      <fieldset className="form-group maintenance-fields" disabled={busy || retry !== null}>
        {item?.kind !== "document" && (
          <WorkPaymentField expenseId={expenseId} currentKm={carOdometerKm} disabled={readingReceipt} onSelect={(id, date, km) => {
            setExpenseId(id);
            setValue("costRubles", "");
            clearErrors("costRubles");
            if (!dirtyFields.doneDate) setValue("doneDate", date);
            if (!dirtyFields.odometerKm) setValue("odometerKm", km);
          }} />
        )}
        <MaintenanceInput type="date" label={t("CompleteWorkSheet.serviceDate")} registration={register("doneDate")} error={errors.doneDate?.message} />
        <DistanceInput inputMode="numeric" label={t("CompleteWorkSheet.odometerKm")} control={control} name="odometerKm" error={errors.odometerKm?.message} />
        {!expenseId && <>
          <MaintenanceInput inputMode="decimal" label={ledgerLabel(selected.length ? t("CompleteWorkSheet.extraCost") : t("CompleteWorkSheet.cost"))} registration={register("costRubles")} error={errors.costRubles?.message} />
          <p className="maintenance-note">{selected.length
            ? t("CompleteWorkSheet.enterOnlyWhatYouPaidTodaySuppliesFrom")
            : t("CompleteWorkSheet.aPositiveAmountWillBeAddedToExpenses")}</p>
          {showCategory && <MaintenanceField label={t("CompleteWorkSheet.expenseCategory")} error={errors.expenseCategory?.message}>
            {(attributes) => (
              <select {...attributes} {...register("expenseCategory")}>
                {CATEGORIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            )}
          </MaintenanceField>}
        </>}
        <MaintenanceField label={t("CompleteWorkSheet.comment")} error={errors.comment?.message}>
          {(attributes) => <textarea {...attributes} {...register("comment")} rows={2} maxLength={500} />}
        </MaintenanceField>
      </fieldset>

      {item ? (
        <fieldset className="form-group maintenance-fields" disabled={busy || retry !== null}>
          <legend>{t("CompleteWorkSheet.nextDue")}</legend>
          <MaintenanceInput type="date" label={t("CompleteWorkSheet.setDate")} registration={register("nextDueDate")} error={errors.nextDueDate?.message} />
          {autoDate ? <p className="maintenance-note">{t("CompleteWorkSheet.byInterval")} {formatDateRu(autoDate, referenceYear)}</p> : null}
          <DistanceInput inputMode="numeric" label={t("CompleteWorkSheet.setOdometerKm")} control={control} name="nextDueOdometerKm" error={errors.nextDueOdometerKm?.message} />
          {autoKm !== null ? <p className="maintenance-note">{t("CompleteWorkSheet.byInterval")} {formatOdometerKm(autoKm)}</p> : null}
        </fieldset>
      ) : (
        <fieldset className="form-group maintenance-fields" disabled={busy || retry !== null}>
          <legend>{t("CompleteWorkSheet.maintenanceLink")}</legend>
          {!createInterval ? (
            <MaintenanceField label={t("CompleteWorkSheet.linkedTask")} error={errors.maintenanceItemId?.message}>
              {(attributes) => (
                <select {...attributes} {...register("maintenanceItemId")}>
                  {linkedId === null ? <option value="">{t("CompleteWorkSheet.noLink")}</option> : null}
                  {hasUnloadedLink ? <option value={linkedId}>{t("CompleteWorkSheet.currentTask")}</option> : null}
                  {items.map((entry) => (
                    <option key={entry.id} value={entry.id} disabled={!canChangeRecord(entry.createdBy) || (selected.length > 0 && entry.kind === "document")}>
                      {entry.title}
                    </option>
                  ))}
                </select>
              )}
            </MaintenanceField>
          ) : null}
          {blockedLink && <p className="maintenance-note">{t("CompleteWorkSheet.toCloseThisIssueUnlinkTheOtherPerson")}</p>}
          {linkedId === null ? (
            <label className="maintenance-toggle">
              <input type="checkbox" checked={createInterval ?? false} onChange={(event) => toggleInterval(event.target.checked)} />
              {t("CompleteWorkSheet.createARecurringTask")}
            </label>
          ) : <p className="maintenance-note">{t("CompleteWorkSheet.closingThisIssueUpdatesTheSelectedTaskS")}</p>}
          {createInterval ? (
            <>
              <MaintenanceInput inputMode="numeric" label={t("CompleteWorkSheet.intervalMonths")} registration={register("intervalMonths")} error={errors.intervalMonths?.message} />
              <DistanceInput inputMode="numeric" label={t("CompleteWorkSheet.intervalKm")} control={control} name="intervalKm" error={errors.intervalKm?.message} />
            </>
          ) : null}
        </fieldset>
      )}
    </MaintenanceFormSheet>
  );
}
