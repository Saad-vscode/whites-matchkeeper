import type { ScoreDraft } from "./scoring-types";

// Compatibility exports; browser persistence remains here.
export type { ScoreSnapshot, ScoreOperation, ScoreDraft } from "./scoring-types";
export { replay } from "./scoring-replay";

export function draftKey(userId: string, matchId: string) { return `crease:score:v1:${userId}:${matchId}`; }
export function loadDraft(key: string): ScoreDraft | null {
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as ScoreDraft;
    return value.base?.match && Array.isArray(value.base.deliveries) && Array.isArray(value.queue) ? value : null;
  } catch { return null; }
}
export function saveDraft(key: string, draft: ScoreDraft) { localStorage.setItem(key, JSON.stringify(draft)); }