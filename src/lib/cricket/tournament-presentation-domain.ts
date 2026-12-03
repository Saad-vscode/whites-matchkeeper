import { matchStageTitle } from "./match-stage";
import type { MatchRow } from "./match-types";
export const isFinal = (m: MatchRow) =>
  matchStageTitle(m.rules)?.toLowerCase() === "final" ||
  (m.rules &&
    typeof m.rules === "object" &&
    !Array.isArray(m.rules) &&
    m.rules["playoffNode"] === "final");
