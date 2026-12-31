import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AdminLoginSection } from "@shared/types";
import { syncTelegramBackButton } from "./telegram.ts";

export const adminSections = [
  { id: "users", path: "/admin", label: "Участники", icon: "people" },
  { id: "invites", path: "/admin/invites", label: "Приглашения", icon: "receipt" },
  { id: "analytics", path: "/admin/analytics", label: "Аналитика", icon: "chart" },
  { id: "ops", path: "/admin/ops", label: "Система", icon: "gauge" },
] as const satisfies readonly { id: AdminLoginSection; path: string; label: string; icon: string }[];
export type AdminSection = typeof adminSections[number];

export function currentAdminSection() {
  const path = window.location.pathname.replace(/\/$/, "");
  return adminSections.find((section) => section.path === path);
}

export function useAdminNavigation(allowed: boolean | undefined, tgReadyTick: number) {
  const [section, setSection] = useState(currentAdminSection);
  const returning = useRef(false);
  const profileRef = useCallback((button: HTMLButtonElement | null) => {
    if (returning.current && button) {
      returning.current = false;
      button.focus({ preventScroll: true });
    }
  }, []);
  useEffect(() => {
    const onPop = () => setSection(currentAdminSection());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  function toGarage() {
    window.history.replaceState(null, "", "/");
    setSection(undefined);
  }

  useLayoutEffect(() => {
    if (section) returning.current = allowed === true;
  }, [section, allowed]);

  useEffect(() => {
    if (!section || allowed === undefined) return;
    return syncTelegramBackButton(true, () => {
      if (allowed && window.history.state?.adminDepth) window.history.back();
      else toGarage();
    });
  }, [section, allowed, tgReadyTick]);

  function navigate(next: AdminSection) {
    if (!allowed || next === section) return;
    if (window.self !== window.top) {
      window.open(next.path, "_blank", "noopener,noreferrer");
      return;
    }
    const previous = window.history.state;
    const adminDepth = section ? (previous?.adminDepth ?? 0) + 1 : 1;
    const fromGarage = !section || previous?.fromGarage === true;
    window.history.pushState({ adminDepth, fromGarage }, "", next.path);
    setSection(next);
  }

  function exit() {
    // A direct link has no known garage entry. Never send it to an external referrer.
    const state = window.history.state;
    if (state?.fromGarage && state.adminDepth) window.history.go(-state.adminDepth);
    else toGarage();
  }

  return { section: allowed ? section : undefined, denied: Boolean(section) && allowed === false, navigate, exit, profileRef };
}
