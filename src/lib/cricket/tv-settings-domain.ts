import { HIGHLIGHTS, type HighlightKind } from "./tv-highlights";
export type AnimationSettings = {
  enabled: boolean;
  duration: number;
  motion: "full" | "reduced";
  events: Record<HighlightKind, boolean>;
};
export function defaultAnimationSettings(enabled = true): AnimationSettings {
  return {
    enabled: enabled,
    duration: 2800,
    motion: "full",
    events: Object.fromEntries(Object.keys(HIGHLIGHTS).map((k) => [k, true])) as Record<
      HighlightKind,
      boolean
    >,
  };
}
export function resolveAnimationSettings(raw: string | null, enabled = true): AnimationSettings {
  const base = defaultAnimationSettings(enabled);
  try {
    const value = JSON.parse(raw ?? "{}");
    if (typeof value.enabled === "boolean") base.enabled = value.enabled;
    if ([2000, 2500, 2800, 3000].includes(value.duration)) base.duration = value.duration;
    if (value.motion === "reduced") base.motion = "reduced";
    // New dismissal variants inherit an existing opt-out until explicitly configured.
    if (value.events?.wicket === false) {
      base.events.caught = false;
      base.events.stumped = false;
    }
    for (const key of Object.keys(HIGHLIGHTS) as HighlightKind[])
      if (typeof value.events?.[key] === "boolean") base.events[key] = value.events[key];
  } catch {
    /* Defaults also support server rendering and unavailable storage. */
  }
  return base;
}
