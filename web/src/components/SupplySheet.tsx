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
  const { control, register, handleSubmit, formState: { errors, isSubmitting } } =
    useForm<SupplyForm, unknown, SupplyValues>({
      resolver: zodResolver(supplySchema),
      defaultValues: {
        name: "",
        unit: "pcs",
        quantity: "1",
        location: "garage",
        purchaseDate: todayIso(),
        costRubles: "",
      },
    });
  const liters = useWatch({ control, name: "unit" }) === "ml";
  const busy = isSubmitting || create.isPending;
  const retry = create.isError && (!(create.error instanceof ApiError) || create.error.status >= 500)
    ? create.variables.body
    : null;

  function save(body: CreateSupplyRequest) {
    if (busy) return;
    create.mutate({ body, idempotencyKey }, {
      onSuccess: () => onSaved(body.amountKopecks
        ? `Расходник добавлен · ${formatKopecks(body.amountKopecks)} в расходах`
        : "Расходник добавлен"),
    });
  }

  return (
    <MaintenanceFormSheet
      title="Новый расходник"
      busy={busy}
      error={create.error}
      saveLabel={retry ? "Повторить" : "Сохранить"}
      onClose={onClose}
      onSubmit={retry ? (event) => { event.preventDefault(); save(retry); } : handleSubmit(save)}
    >
      {retry ? <p className="maintenance-note">Повторите отправку, чтобы проверить, сохранилась ли покупка.</p> : null}
      <fieldset className="form-group maintenance-fields" disabled={busy || retry !== null}>
        <MaintenanceInput label="Название" placeholder="Например, масло 5W-30" maxLength={120}
          registration={register("name")} error={errors.name?.message} />
        <div className="supply-amount-fields">
          <MaintenanceField label="Единица" error={errors.unit?.message}>
            {(attributes) => (
              <select {...attributes} {...register("unit")}>
                <option value="pcs">Штуки</option>
                <option value="ml">Литры</option>
              </select>
            )}
          </MaintenanceField>
          <MaintenanceInput label={liters ? "Количество, л" : "Количество, шт."} inputMode={liters ? "decimal" : "numeric"}
            registration={register("quantity")} error={errors.quantity?.message} />
        </div>
        <MaintenanceField label="Место хранения" error={errors.location?.message}>
          {(attributes) => (
            <select {...attributes} {...register("location")}>
              {Object.entries(SUPPLY_LOCATIONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          )}
        </MaintenanceField>
        <MaintenanceInput label="Дата покупки" type="date" registration={register("purchaseDate")} error={errors.purchaseDate?.message} />
        <MaintenanceInput label="Сумма покупки, ₽" inputMode="decimal" placeholder="Необязательно"
          registration={register("costRubles")} error={errors.costRubles?.message} />
        <p className="maintenance-note">Сумма за всю партию попадёт в расходы. Если покупка уже учтена, оставьте поле пустым.</p>
      </fieldset>
    </MaintenanceFormSheet>
  );
}
