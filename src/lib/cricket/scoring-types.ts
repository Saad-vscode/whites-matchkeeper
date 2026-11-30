import type { Delivery } from "./engine";
import type { MatchRow } from "./match-types";

export interface ScoreSnapshot { match: MatchRow; deliveries: Delivery[] }
export interface ScoreOperation {
  id: string;
  kind: "ball" | "undo" | "edit" | "state";
  delivery: Delivery | null;
  patch: Partial<MatchRow>;
  reason: string;
}
export interface ScoreDraft { base: ScoreSnapshot; queue: ScoreOperation[] }

