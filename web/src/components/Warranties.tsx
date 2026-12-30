import { lazy, Suspense, type ComponentProps } from "react";

const WarrantyPanel = lazy(() => import("./WarrantyPanel.tsx").then(module => ({ default: module.Warranties })));

export function Warranties(props: ComponentProps<typeof WarrantyPanel>) {
  return <Suspense fallback={<div aria-busy="true" className="min-h-tap" />}>
    <WarrantyPanel {...props} />
  </Suspense>;
}
