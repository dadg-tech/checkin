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
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    let active = true;
    function update() {
      if (media.matches) setFeatures(null);
      else void import("./features.tsx").then(module => {
        if (active && !media.matches) setFeatures(module);
      }, () => {});
    }
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(update); });
    media.addEventListener("change", update);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      media.removeEventListener("change", update);
    };
  }, [setFeatures]);
}
