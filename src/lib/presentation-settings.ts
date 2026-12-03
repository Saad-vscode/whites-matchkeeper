import { globalDefault } from './global-settings';
import { useEffect, useState } from "react";
export const PRESENTATION_EVENT = "crease-presentation-settings";
import { defaults, resolvePresentation, type PresentationSettings } from "./presentation-settings-domain";
export { defaults, type PresentationSettings } from "./presentation-settings-domain";
export function readPresentation(): PresentationSettings {
  const next = { ...defaults,
    celebration: globalDefault('celebration', defaults.celebration),
    duration: globalDefault('celebration_duration', defaults.duration),
    style: globalDefault('celebration_style', defaults.style),
    honoursSeconds: globalDefault('honours_seconds', defaults.honoursSeconds),
    honoursRuns: globalDefault('honours_runs', defaults.honoursRuns),
    honoursWickets: globalDefault('honours_wickets', defaults.honoursWickets),
    honoursPlayer: globalDefault('honours_player', defaults.honoursPlayer),
    honoursMatches: globalDefault('honours_matches', defaults.honoursMatches),
  };
  let raw: string | null = null;
  try { raw = localStorage.getItem("crease-presentation"); } catch { /* Browser defaults. */ }
  return resolvePresentation(raw, next);
}
export function savePresentation(s: PresentationSettings) {
  localStorage.setItem("crease-presentation", JSON.stringify(s));
  window.dispatchEvent(new Event(PRESENTATION_EVENT));
}
export function usePresentation() {
  const [s, set] = useState(defaults);
  useEffect(() => {
    const refresh = () => set(readPresentation());
    refresh();
    window.addEventListener(PRESENTATION_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(PRESENTATION_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  return s;
}
export function AppAppearance() {
  const s = usePresentation();
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const root = document.documentElement;
      root.dataset["appMode"] = s.mode === "system" ? (media.matches ? "dark" : "light") : s.mode;
      root.dataset["appAccent"] = s.accent;
      root.dataset["appFont"] = s.font;
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [s.mode, s.accent, s.font]);
  return null;
}
