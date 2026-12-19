import { t } from "../lib/i18n.ts";
import { useId, useLayoutEffect, useRef, type ComponentProps, type FormEventHandler, type ReactNode } from "react";
import type { UseFormRegisterReturn } from "react-hook-form";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { getErrorMessage } from "../lib/api.ts";
import { DraggableSheet } from "./DraggableSheet.tsx";

interface MaintenanceFormSheetProps {
  title: string;
  busy: boolean;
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
  error,
  errorMessage,
  saveLabel = t("Сохранить", "Save"),
  saveDisabled = false,
  hideSave = false,
  onClose,
  onSubmit,
  children,
}: MaintenanceFormSheetProps) {
  const { readOnly } = useGarageAccess();
  const formId = useId();
  const errorRef = useRef<HTMLDivElement>(null);
  const shownError = errorMessage ?? (error ? getErrorMessage(error) : null);
  useLayoutEffect(() => {
    if (shownError) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [shownError]);

  return (
    <DraggableSheet
      open
      title={title}
      formLayout
      focusOnOpen
      dismissDisabled={busy}
      onClose={onClose}
      leftAction={
        <button className="sheet-nav-btn left" type="button" onClick={onClose} disabled={busy}>
          {t("Отмена", "Cancel")}
        </button>
      }
      rightAction={hideSave ? undefined : (
        <button className="sheet-nav-btn right" type="submit" form={formId} disabled={busy || saveDisabled || readOnly}>
          {busy ? t("Сохраняем…", "Saving…") : saveLabel}
        </button>
      )}
    >
      <form id={formId} className="maintenance-form" noValidate onSubmit={readOnly ? (event) => event.preventDefault() : onSubmit} aria-busy={busy}>
        {shownError ? <div ref={errorRef} className="sheet-error-box" role="alert">{shownError}</div> : null}
        {children}
      </form>
    </DraggableSheet>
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
