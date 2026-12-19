import { createContext, type RefObject } from "react";

export const SheetHost = createContext<{
  viewport: HTMLElement | null;
  registerOpenSheet: () => () => void;
} | null>(null);

export const SheetPresence = createContext<{
  open: boolean;
  loadingShown: RefObject<boolean>;
  loadingEnter: RefObject<Promise<unknown> | null>;
  onExited: () => void;
} | null>(null);
