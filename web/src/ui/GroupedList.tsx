import type { ComponentPropsWithRef } from "react";
import { cn } from "./cn.ts";

export function GroupedList({ className, ...props }: ComponentPropsWithRef<"div">) {
  return <div {...props} className={cn("r-list mobile-flat-list min-w-0", className)} />;
}

export function ListRow({ className, ...props }: ComponentPropsWithRef<"button">) {
  return <button type="button" {...props} className={cn("r-row min-h-tap text-start", className)} />;
}
