import { globalDefault } from '../global-settings';
import { useEffect, useState } from "react";
import { defaultAnimationSettings as animationDefaults, resolveAnimationSettings, type AnimationSettings } from "./tv-settings-domain";
export type { AnimationSettings } from "./tv-settings-domain";
export const TV_SETTINGS_EVENT = "crease-tv-settings";
const KEY = "crease-tv-animations";
export function defaultAnimationSettings(): AnimationSettings {
  return animationDefaults(globalDefault('animations', true));
}
export function readAnimationSettings(): AnimationSettings {
  const enabled = globalDefault('animations', true);
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { /* Defaults support unavailable storage. */ }
  return resolveAnimationSettings(raw, enabled);
}
export function saveAnimationSettings(settings: AnimationSettings) {
  localStorage.setItem(KEY, JSON.stringify(settings));
  window.dispatchEvent(new Event(TV_SETTINGS_EVENT));
}
export function useAnimationSettings() {
  const [settings, setSettings] = useState(defaultAnimationSettings);
  useEffect(() => {
    const refresh = () => setSettings(readAnimationSettings());
    refresh();
    window.addEventListener("storage", refresh);
    window.addEventListener(TV_SETTINGS_EVENT, refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener(TV_SETTINGS_EVENT, refresh);
    };
  }, []);
  return settings;
}
