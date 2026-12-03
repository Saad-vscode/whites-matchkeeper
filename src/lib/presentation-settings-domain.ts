export const defaults = {
  mode: "light",
  accent: "teal",
  font: "modern",
  celebration: true,
  duration: 10000,
  style: "stadium",
  motion: "full",
  honoursSeconds: 8,
  honoursRuns: true,
  honoursWickets: true,
  honoursPlayer: true,
  honoursMatches: true,
};
export type PresentationSettings = typeof defaults;
export function resolvePresentation(raw: string | null, base: PresentationSettings = defaults): PresentationSettings {
  const next = { ...base };
  try {
    const s = JSON.parse(raw ?? "{}");
    for (const [key, options] of Object.entries({
      mode: ["light", "dark", "system"],
      accent: ["teal", "blue", "violet"],
      font: ["modern", "classic"],
      style: ["classic", "stadium", "gold"],
      motion: ["full", "reduced"],
      duration: [5000, 10000, 15000],
    })) {
      if ((options as unknown[]).includes(s[key])) Object.assign(next, { [key]: s[key] });
    }
    if (typeof s.celebration === "boolean") next.celebration = s.celebration;
    for (const key of ["honoursRuns", "honoursWickets", "honoursPlayer", "honoursMatches"] as const)
      if (typeof s[key] === "boolean") next[key] = s[key];
    if (Number.isInteger(s.honoursSeconds) && s.honoursSeconds >= 5 && s.honoursSeconds <= 10)
      next.honoursSeconds = s.honoursSeconds;
  } catch {
    /* Browser defaults. */
  }
  return next;
}
