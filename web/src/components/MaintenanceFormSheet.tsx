import { ReadingInput } from "./ReadingInput.tsx";
import { regional, fromMetric } from "../lib/regional.ts";
import { distanceLabel } from "../lib/money.ts";
import { t } from "../lib/i18n.ts";
import { SheetHost } from "../ui/SheetHost.ts";
import { useContext, useId, useLayoutEffect, useRef, type ComponentProps, type FormEventHandler, type ReactNode } from "react";
import { useController, type UseFormRegisterReturn, type FieldValues, type FieldPath, type UseControllerProps } from "react-hook-form";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { getErrorMessage } from "../lib/api.ts";
import { Sheet } from "../ui/Sheet.tsx";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";

interface MaintenanceFormSheetProps {
  title: string;
  busy: boolean;
  dirty?: boolean;
  error: unknown;
  errorMessage?: string;
  saveLabel?: string;
  saveDisabled?: boolean;
  hideSave?: boolean;
  onClose: () => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
  children: ReactNode;
}

export function MaintenanceFormSheet({
  title,
  busy,
  dirty = false,
  error,
  errorMessage,
  saveLabel = t("MaintenanceFormSheet.save"),
  saveDisabled = false,
  hideSave = false,
  onClose,
  onSubmit,
  children,
}: MaintenanceFormSheetProps) {
  const { canWriteNonFuel } = useGarageAccess();
  const compact = useContext(SheetHost)?.viewport?.dataset.layout === "compact";
  const formId = useId();
  const errorRef = useRef<HTMLDivElement>(null);
  const lastField = useRef<HTMLElement>(null);
  const shownError = errorMessage ?? (error ? getErrorMessage(error) : null);
  const { requestClose, discardDialog } = useDiscardChanges({
    dirty, busy, onClose, telegram: true,
    onKeepEditing: () => {
      lastField.current?.focus({ preventScroll: true });
      lastField.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    },
  });
  useLayoutEffect(() => {
    if (shownError) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [shownError]);

  function rememberField({ target }: { target: EventTarget }) {
    if (target instanceof HTMLElement && target.matches("input,select,textarea")) lastField.current = target;
  }

  const iconSave = compact && !hideSave && saveLabel === t("MaintenanceFormSheet.save");
  const footerSave = compact && !iconSave;
  const cancel = <button className={"sheet-nav-btn " + (footerSave ? "right" : "left")} type="button" onClick={requestClose} disabled={busy}>
    {t("MaintenanceFormSheet.cancel")}
  </button>;
  const save = !hideSave && <button className={footerSave ? "sheet-primary-btn" : "sheet-nav-btn right"}
    type="submit" form={formId} disabled={busy || saveDisabled || !canWriteNonFuel}
    aria-busy={busy} aria-label={busy && iconSave ? t("MaintenanceFormSheet.saving") : undefined}>
    {busy && !iconSave ? t("MaintenanceFormSheet.saving") : saveLabel}
  </button>;

  return (
    <Sheet
      open
      title={title}
      formLayout
      focusOnOpen
      dismissDisabled={busy}
      onClose={requestClose}
      leftAction={!footerSave && cancel}
      rightAction={footerSave ? cancel : save}
      bottomAction={footerSave && save}
    >
      <form id={formId} className="maintenance-form" noValidate onSubmit={!canWriteNonFuel || busy ? (event) => event.preventDefault() : onSubmit} aria-busy={busy}
        onFocusCapture={rememberField} onChangeCapture={rememberField}>
        {shownError ? <div ref={errorRef} className="sheet-error-box" role="alert">{shownError}</div> : null}
        {children}
      </form>
      {discardDialog}
    </Sheet>
  );
}

interface FieldAttributes {
  id: string;
  "aria-invalid": boolean;
  "aria-describedby"?: string;
}

export function MaintenanceField({
  label,
  error,
  children,
}: {
  label: string;
  error?: string;
  children: (attributes: FieldAttributes, labelId: string) => ReactNode;
}) {
  const id = useId();
  const labelId = `${id}-label`;
  const errorId = `${id}-error`;
  return (
    <div className="maintenance-field">
      <label id={labelId} htmlFor={id}>{label}</label>
      {children({ id, "aria-invalid": Boolean(error), "aria-describedby": error ? errorId : undefined }, labelId)}
      {error ? <span id={errorId} className="maintenance-field-error" role="alert">{error}</span> : null}
    </div>
  );
}

type MaintenanceInputProps = Pick<ComponentProps<"input">, "inputMode" | "type" | "maxLength" | "placeholder" | "onInput"> & {
  label: string;
  error?: string;
  registration: UseFormRegisterReturn;
};

export function MaintenanceInput({ label, error, registration, ...props }: MaintenanceInputProps) {
  return (
    <MaintenanceField label={label} error={error}>
      {(attributes) => <input {...attributes} {...registration} {...props} />}
    </MaintenanceField>
  );
}

export function DistanceInput<T extends FieldValues, Output>({
  label, error, control, name, rules, placeholder, ...props
}: Omit<MaintenanceInputProps, "registration"> & UseControllerProps<T, FieldPath<T>, Output> & { groupKilometers?: boolean }) {
  const { field } = useController({ control, name, rules });
  return (
    <MaintenanceField label={distanceLabel(label)} error={error}>
      {(attributes) => <ReadingInput {...attributes} {...props} {...field}
        unit={regional.distance}
        value={String(field.value ?? "")}
        placeholder={placeholder && /^\d+$/.test(placeholder) ? fromMetric(placeholder, regional.distance) : placeholder}
        onReading={value => field.onChange(value)} />}
    </MaintenanceField>
  );
}
