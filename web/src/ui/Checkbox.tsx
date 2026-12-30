import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Icon } from "./Icon.tsx";

export function Checkbox({ checked, disabled, onChange }: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return <BaseCheckbox.Root checked={checked} disabled={disabled} onCheckedChange={onChange}
    className="grid size-5 shrink-0 place-items-center rounded-[6px] border border-solid border-divider data-checked:bg-action data-checked:text-panel">
    <BaseCheckbox.Indicator><Icon name="check" size={16} /></BaseCheckbox.Indicator>
  </BaseCheckbox.Root>;
}
