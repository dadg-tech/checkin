import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import type { ReactNode } from "react";

interface ChoiceGroupProps<T extends string | number> {
  label: string;
  className: string;
  buttonClassName?: string;
  disabled?: boolean;
  choices: readonly T[];
  value: NoInfer<T> | null;
  onChange: (next: T) => void;
  children: (item: T) => ReactNode;
}

// One required choice. A null value represents a custom input outside the presets.
export function ChoiceGroup<const T extends string | number>({
  label, className, buttonClassName, disabled, choices, value, onChange, children,
}: ChoiceGroupProps<T>) {
  return <ToggleGroup className={className} aria-label={label} disabled={disabled}
    value={value === null ? [] : [String(value)]}
    onValueChange={([key]) => {
      const next = choices.find(item => String(item) === key);
      if (next !== undefined) onChange(next);
    }}>
    {choices.map(item => <Toggle key={item} value={String(item)} className={buttonClassName}>
      {children(item)}
    </Toggle>)}
  </ToggleGroup>;
}
