import type { ReactNode } from "react";

export function GarageMapLoading({ children }: { children?: ReactNode }) {
  return (
    <div className="garage-loading">
      <div className="garage-stage" role={children ? "status" : undefined}>{children}</div>
      <div className="garage-panel" aria-hidden="true" />
    </div>
  );
}
