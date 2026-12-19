import type { PartPosition } from "@shared/types";

type Placement = Pick<PartPosition, "side" | "axle">;
const column = { flex: "1 1 7.5rem" };

export function PartPositionFields({ value, onChange, disabled }: {
  value: PartPosition; onChange: (patch: Placement) => void; disabled?: boolean;
}) {
  const conflict = (value.zone === "front" && value.axle === "rear") || (value.zone === "rear" && value.axle === "front");
  const warning = conflict ? "Ось не совпадает с выбранной подвеской." : "";
  return <div className="own-row">
    <label style={column}>Ось
      <select value={value.axle ?? ""} disabled={disabled}
        ref={node => { node?.setCustomValidity(warning); }}
        onChange={event => onChange({ axle: (event.target.value || undefined) as Placement["axle"] })}>
        <option value="">Не задана</option>
        <option value="front" disabled={value.zone === "rear"}>Передняя</option>
        <option value="rear" disabled={value.zone === "front"}>Задняя</option>
      </select>
    </label>
    <label style={column}>Сторона
      <select value={value.side ?? ""} disabled={disabled}
        onChange={event => onChange({ side: (event.target.value || undefined) as Placement["side"] })}>
        <option value="">Не задана</option>
        <option value="left">Левая</option>
        <option value="right">Правая</option>
      </select>
    </label>
    {warning && <p className="own-error" role="alert">{warning}</p>}
  </div>;
}
