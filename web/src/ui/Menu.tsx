import { Menu as Base } from "@base-ui/react/menu";
import { useRef, type ReactNode } from "react";
import { GlassButton } from "./GlassSurface.tsx";
import { Icon } from "./Icon.tsx";

export function Menu<T extends string>({ label, trigger, value, onChange, items }: {
  label: string;
  trigger: ReactNode;
  value: T;
  onChange: (value: T) => void;
  items: readonly (readonly [T, string])[];
}) {
  const host = useRef<HTMLDivElement>(null);
  return <div className="m-actions" ref={host}>
    <Base.Root modal={false}>
      <Base.Trigger render={<GlassButton />} className="m-icon theme-toggle" aria-label={label}>{trigger}</Base.Trigger>
      <Base.Portal container={host} className="appearance-portal">
        <Base.Positioner align="end" sideOffset={8} collisionPadding={12} className="appearance-anchor">
          <Base.Popup className="appearance" aria-label={label}>
            <Base.RadioGroup value={value} onValueChange={onChange}>
              {items.map(([key, title]) => <Base.RadioItem key={key} value={key} closeOnClick>
                {title}
                <Base.RadioItemIndicator><Icon name="check" className="ic" /></Base.RadioItemIndicator>
              </Base.RadioItem>)}
            </Base.RadioGroup>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  </div>;
}
