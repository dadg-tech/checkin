import type { MaintenanceItem, RecordAuthor } from "@shared/types";
import { t } from "../lib/i18n.ts";

export function maintenanceAssigneeLabel(item: MaintenanceItem) {
  if (item.assignedUserId == null) return t("MaintenanceAssigneeField.unassigned");
  return item.assignedUserName?.trim() || t("MaintenanceAssigneeField.member", { id: item.assignedUserId });
}

export function MaintenanceAssigneeField({ value, assignees, disabled, onChange }: {
  value: number | null;
  assignees: RecordAuthor[];
  disabled: boolean;
  onChange: (id: number | null) => void;
}) {
  return <label className="form-group">
    {t("MaintenanceAssigneeField.assignee")}
    <select className="input" value={value ?? ""} disabled={disabled}
      onChange={event => onChange(event.target.value === "" ? null : Number(event.target.value))}>
      <option value="">{t("MaintenanceAssigneeField.unassigned")}</option>
      {value != null && !assignees.some(person => person.id === value) && (
        <option value={value}>{t("MaintenanceAssigneeField.member", { id: value })}</option>
      )}
      {assignees.map(person => (
        <option key={person.id} value={person.id}>
          {person.displayName.trim() || t("MaintenanceAssigneeField.member", { id: person.id })}
        </option>
      ))}
    </select>
  </label>;
}
