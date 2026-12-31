import "../styles/records.css";
import "../styles/secondary.css";
import { ledgerLabel } from "../lib/money.ts";
import { t } from "../lib/i18n.ts";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm, useWatch } from "react-hook-form";
import type { z } from "zod";
import type { CreateSupplyRequest } from "@shared/types";
import { ApiError } from "../lib/api.ts";
import { todayIso } from "../lib/date.ts";
import { supplySchema } from "../lib/maintenance.ts";
import { formatKopecks } from "../lib/money.ts";
import { useCreateSupplyMutation } from "../lib/queries.ts";
import { SUPPLY_LOCATIONS } from "../lib/supplies.ts";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";
import { MaintenanceField, MaintenanceFormSheet, MaintenanceInput } from "./MaintenanceFormSheet.tsx";

type SupplyForm = z.input<typeof supplySchema>;
type SupplyValues = z.output<typeof supplySchema>;

interface SupplySheetProps {
  idempotencyKey: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function SupplySheet({ idempotencyKey, onClose, onSaved }: SupplySheetProps) {
  const create = useCreateSupplyMutation();
  const { control, register, handleSubmit, formState: { errors, isDirty, isSubmitting } } =
    useForm<SupplyForm, unknown, SupplyValues>({
      resolver: zodResolver(supplySchema),
      defaultValues: {
        name: "",
        sku: "",
        unit: "pcs",
        quantity: "1",
        location: "garage",
        purchaseDate: todayIso(),
        costRubles: "",
      },
    });
  const liters = useWatch({ control, name: "unit" }) === "ml";
  const busy = isSubmitting || create.isPending;
  const { requestClose, discardDialog } = useDiscardChanges({ dirty: isDirty, busy, onClose });
  const retry = create.isError && (!(create.error instanceof ApiError) || create.error.status >= 500)
    ? create.variables.body
    : null;

  function save(body: CreateSupplyRequest) {
    if (busy) return;
    create.mutate({ body, idempotencyKey }, {
      onSuccess: () => onSaved(body.amountKopecks
        ? t("SupplySheet.supplyAddedFormatKopecksRecordedInExpenses", { formatKopecks: formatKopecks(body.amountKopecks) })
        : t("SupplySheet.supplyAdded")),
    });
  }

  return (
    <MaintenanceFormSheet
      title={t("SupplySheet.newSupply")}
      busy={busy}
      error={create.error}
      saveLabel={retry ? t("SupplySheet.retry") : t("SupplySheet.save")}
      onClose={requestClose}
      onSubmit={retry ? (event) => { event.preventDefault(); save(retry); } : handleSubmit(save)}
    >
      {retry ? <p className="maintenance-note">{t("SupplySheet.submitAgainToCheckWhetherThePurchaseWas")}</p> : null}
      <fieldset className="form-group maintenance-fields" disabled={busy || retry !== null}>
        <MaintenanceInput label={t("SupplySheet.name")} placeholder={t("SupplySheet.eG5W30Oil")} maxLength={120}
          registration={register("name")} error={errors.name?.message} />
        <MaintenanceInput label={t("Parts.partNumber")} placeholder={t("SupplySheet.optional")} maxLength={80}
          registration={register("sku")} error={errors.sku?.message} />
        <div className="supply-amount-fields">
          <MaintenanceField label={t("SupplySheet.unit")} error={errors.unit?.message}>
            {(attributes) => (
              <select {...attributes} {...register("unit")}>
                <option value="pcs">{t("SupplySheet.pieces")}</option>
                <option value="ml">{t("SupplySheet.liters")}</option>
              </select>
            )}
          </MaintenanceField>
          <MaintenanceInput label={liters ? t("SupplySheet.quantityL") : t("SupplySheet.quantityPcs")} inputMode={liters ? "decimal" : "numeric"}
            registration={register("quantity")} error={errors.quantity?.message} />
        </div>
        <MaintenanceField label={t("SupplySheet.storageLocation")} error={errors.location?.message}>
          {(attributes) => (
            <select {...attributes} {...register("location")}>
              {Object.entries(SUPPLY_LOCATIONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          )}
        </MaintenanceField>
        <MaintenanceInput label={t("SupplySheet.purchaseDate")} type="date" registration={register("purchaseDate")} error={errors.purchaseDate?.message} />
        <MaintenanceInput label={ledgerLabel(t("SupplySheet.purchaseAmount"))} inputMode="decimal" placeholder={t("SupplySheet.optional")}
          registration={register("costRubles")} error={errors.costRubles?.message} />
        <p className="maintenance-note">{t("SupplySheet.theTotalBatchCostWillBeRecordedAs")}</p>
      </fieldset>
      {discardDialog}
    </MaintenanceFormSheet>
  );
}
