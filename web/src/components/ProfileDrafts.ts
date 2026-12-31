import { createContext, useCallback, useContext, useLayoutEffect, useState } from "react";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";

// Only the presence of edits crosses the sheet boundary. Credentials stay in their form.
export const ProfileDrafts = createContext<(() => () => void) | null>(null);

export function useProfileDraft(dirty: boolean) {
  const register = useContext(ProfileDrafts);
  useLayoutEffect(() => {
    if (dirty) return register?.();
  }, [dirty, register]);
}

export function useProfileClose(onClose: () => void, telegram = false) {
  const [count, setCount] = useState(0);
  const register = useCallback(() => {
    setCount(value => value + 1);
    return () => setCount(value => value - 1);
  }, []);
  const guard = useDiscardChanges({ dirty: count > 0, onClose, telegram });
  return { register, ...guard };
}
