import { t } from '../../lib/i18n.ts';
import type { PartPosition } from "@shared/types";

type Placement = Pick<PartPosition, "side" | "axle">;
const column = { flex: "1 1 7.5rem" };

export function PartPositionFields({ value, onChange, disabled }: {
  value: PartPosition; onChange: (patch: Placement) => void; disabled?: boolean;
}) {
  const conflict = (value.zone === "front" && value.axle === "rear") || (value.zone === "rear" && value.axle === "front");
  const warning = conflict ? t("PartPositionFields.theAxleDoesNotMatchTheSelectedSuspension") : "";
  return <div className="own-row">
    <label style={column}>{t("PartPositionFields.axle")}
      <select value={value.axle ?? ""} disabled={disabled}
        ref={node => { node?.setCustomValidity(warning); }}
        onChange={event => onChange({ axle: (event.target.value || undefined) as Placement["axle"] })}>
        <option value="">{t("PartPositionFields.unspecified")}</option>
        <option value="front" disabled={value.zone === "rear"}>{t("PartPositionFields.front")}</option>
        <option value="rear" disabled={value.zone === "front"}>{t("PartPositionFields.rear")}</option>
      </select>
    </label>
    <label style={column}>{t("PartPositionFields.side")}
      <select value={value.side ?? ""} disabled={disabled}
        onChange={event => onChange({ side: (event.target.value || undefined) as Placement["side"] })}>
        <option value="">{t("PartPositionFields.unspecified")}</option>
        <option value="left">{t("PartPositionFields.left")}</option>
        <option value="right">{t("PartPositionFields.right")}</option>
      </select>
    </label>
    {warning && <p className="own-error" role="alert">{warning}</p>}
  </div>;
}
