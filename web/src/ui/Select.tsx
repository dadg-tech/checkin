import { Select as BaseSelect } from "@base-ui/react/select";
import { useRef } from "react";
import { Icon } from "./Icon.tsx";

export function Select({ label, value, items, disabled, onChange }: {
  label: string;
  value: string;
  items: { value: string; label: string }[];
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  return <div ref={host} className="form-cell profile-weather-city">
    <span>{label}</span>
    <BaseSelect.Root items={items} value={value} disabled={disabled} modal={false}
      onValueChange={next => { if (next !== null) onChange(next); }}>
      <BaseSelect.Trigger className="inline-flex items-center justify-end gap-2" aria-label={label}>
        <BaseSelect.Value />
        <BaseSelect.Icon><Icon name="chevron-down" size={16} /></BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal container={host}>
        <BaseSelect.Positioner sideOffset={6} align="end" alignItemWithTrigger={false} className="z-[var(--layer-preview)]">
          <BaseSelect.Popup data-sheet-child="" className="min-w-[var(--anchor-width)] max-w-[var(--available-width)] overflow-hidden rounded-card bg-panel text-content shadow-[var(--elev-2)]">
            <BaseSelect.List className="max-h-[min(20rem,var(--available-height))] overflow-y-auto overscroll-contain p-1">
              {items.map(item => <BaseSelect.Item key={item.value} value={item.value}
                className="flex min-h-tap cursor-pointer items-center justify-between gap-3 rounded-[12px] px-3 data-highlighted:bg-[var(--surface-2)]">
                <BaseSelect.ItemText>{item.label}</BaseSelect.ItemText>
                <BaseSelect.ItemIndicator><Icon name="check" size={16} /></BaseSelect.ItemIndicator>
              </BaseSelect.Item>)}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  </div>;
}
