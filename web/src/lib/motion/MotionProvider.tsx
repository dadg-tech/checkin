import { setMorphAnimator } from "./sharedElement.ts";
import { useMediaQuery } from "usehooks-ts";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

type Features = typeof import("./features.tsx");
const Runtime = createContext<Features | null>(null);
const SetRuntime = createContext<(features: Features | null) => void>(() => {});

export function useMotion() {
  return useContext(Runtime);
}

export function MotionProvider({ children }: { children: ReactNode }) {
  const [features, setFeatures] = useState<Features | null>(null);
  return <SetRuntime.Provider value={setFeatures}>
    <Runtime.Provider value={features}>{children}</Runtime.Provider>
  </SetRuntime.Provider>;
}

export function useWorkspaceMotion() {
  const setFeatures = useContext(SetRuntime);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  useEffect(() => {
    if (reduced) {
      setFeatures(null);
      return;
    }
    let active = true;
    function load() {
      void import("./features.tsx").then(module => {
        if (!active) return;
        setMorphAnimator(module.animateElement);
        setFeatures(module);
      }, () => {});
    }
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(load); });
    return () => {
      active = false;
      setMorphAnimator(undefined);
      cancelAnimationFrame(frame);
    };
  }, [setFeatures, reduced]);
}
