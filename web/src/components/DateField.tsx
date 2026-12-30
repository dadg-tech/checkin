import { lazy, Suspense, type Ref } from "react";

const DatePicker = lazy(() => import("../ui/DatePicker.tsx"));

export interface DateFieldProps {
  id: string;
  labelId: string;
  value: string;
  onChange: (iso: string) => void;
  onBlur?: () => void;
  max: string;
  disabled?: boolean;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  fieldRef?: Ref<HTMLInputElement>;
}

export function DateField(props: DateFieldProps) {
  return <Suspense fallback={<div aria-busy="true" style={{ minHeight: "var(--tap-size)" }} />}>
    <DatePicker {...props} />
  </Suspense>;
}
