import { Tabs as Base } from "@base-ui/react/tabs";
import type { ComponentProps } from "react";
import { SelectionPill } from "../lib/motion/SelectionPill.tsx";

function List(props: ComponentProps<typeof Base.List>) {
  return <Base.List activateOnFocus loopFocus {...props} />;
}

function Tab({ indicator, indicatorClassName, children, ...props }: ComponentProps<typeof Base.Tab> & { indicator?: string; indicatorClassName?: string }) {
  return <Base.Tab {...props}>
    {indicator && <SelectionPill id={indicator} className={indicatorClassName} />}{children}
  </Base.Tab>;
}

export const Tabs = { Root: Base.Root, Panel: Base.Panel, List, Tab };
