import { useCallback, useEffect, useState } from "react";

export type Appearance = "system" | "light" | "dark";
export const APPEARANCES: readonly Appearance[] = ["system", "light", "dark"];
const KEY = "simplate.appearance";

export function readAppearance(): Appearance {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

export function resolveAppearance(appearance: Appearance, systemDark: boolean): "light" | "dark" {
  if (appearance === "system") return systemDark ? "dark" : "light";
  return appearance;
}

function apply(appearance: Appearance, systemDark: boolean) {
  document.documentElement.dataset["theme"] = resolveAppearance(appearance, systemDark);
}

/** Follows the system until the pilot picks Light or Dark. The choice is kept on this device. */
export function useAppearance(): [Appearance, (next: Appearance) => void] {
  const [appearance, setAppearance] = useState<Appearance>(readAppearance);

  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    apply(appearance, query.matches);
    const onChange = () => apply(appearance, query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [appearance]);

  const choose = useCallback((next: Appearance) => {
    try {
      if (next === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, next);
    } catch {
      /* The choice still applies for this session. */
    }
    setAppearance(next);
  }, []);

  return [appearance, choose];
}
