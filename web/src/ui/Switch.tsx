import { Switch } from "@base-ui/react/switch";
import type { ReactNode } from "react";

interface ProfileSwitchProps {
  children: ReactNode;
  checked: boolean;
  locked: boolean;
  describedBy?: string;
  onChange: (checked: boolean) => void;
}

export function ProfileSwitch({ children, checked, locked, describedBy, onChange }: ProfileSwitchProps) {
  // Keep the focused row in the tab order while an update is in flight.
  return <Switch.Root nativeButton render={<button type="button" />} className="form-cell profile-switch"
    checked={checked} readOnly={locked} aria-disabled={locked} aria-describedby={describedBy}
    onCheckedChange={onChange}>
    {children}
    <Switch.Thumb aria-hidden="true" />
  </Switch.Root>;
}
