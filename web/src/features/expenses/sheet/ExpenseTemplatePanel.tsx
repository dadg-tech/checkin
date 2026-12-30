import "../../../styles/templates.css";
import { useRef } from "react";
import { flushSync } from "react-dom";
import { t } from "../../../lib/i18n.ts";
import { Icon } from "../../../ui/Icon.tsx";

export function ExpenseTemplatePanel({
  templateKey,
  templateName,
  templateError,
  templateNamePlaceholder,
  isBusy,
  pending,
  draftComment,
  onBegin,
  onCancel,
  onNameChange,
  onSave,
}: {
  templateKey: string | null;
  templateName: string;
  templateError: string | null;
  templateNamePlaceholder: string;
  isBusy: boolean;
  pending: boolean;
  draftComment: string;
  onBegin: (initialName: string) => void;
  onCancel: () => void;
  onNameChange: (name: string) => void;
  onSave: () => void;
}) {
  const templateNameRef = useRef<HTMLInputElement | null>(null);

  if (templateKey) {
    return (
      <div className="form-group template-save-panel">
        <div className="template-save-head justify-between">
          <label htmlFor="expense-template-name" className="template-save-label">
            {t("ExpenseSheet.saveAsTemplate")}
          </label>
          <button
            type="button"
            className="att-text-btn"
            disabled={pending}
            onClick={onCancel}
          >
            {t("ExpenseSheet.cancel")}
          </button>
        </div>
        <div className="odo-inline-row flex items-center gap-2">
          <input
            ref={templateNameRef}
            id="expense-template-name"
            type="text"
            maxLength={60}
            placeholder={`${t("ExpenseSheet.nameEG")} ${templateNamePlaceholder}`}
            value={templateName}
            onChange={(e) => onNameChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onSave();
              }
            }}
          />
          <button
            type="button"
            className="odo-save-btn min-h-tap shrink-0"
            disabled={pending || templateName.trim() === ""}
            onClick={onSave}
          >
            {pending ? "…" : t("ExpenseSheet.saveTemplate")}
          </button>
        </div>
        {templateError ? (
          <div className="template-inline-error" role="alert">
            {templateError}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      <button
        type="button"
        className="template-save-toggle"
        disabled={isBusy}
        onClick={() => {
          flushSync(() => onBegin(draftComment.trim().slice(0, 60)));
          templateNameRef.current?.focus();
        }}
      >
        <Icon name="bookmark" size={16} /> {t("ExpenseSheet.saveAsTemplate")}
      </button>
    </div>
  );
}
