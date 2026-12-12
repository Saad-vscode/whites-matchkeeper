import { createContext, useContext } from "react";
import type { MobileApplication } from "./application";
import type { PolicyFacts } from "../authorization/policy";

export type MobileUi = {
  app: MobileApplication;
  revision: number;
  tournamentName?: string | undefined;
  features: PolicyFacts["features"];
  openScore: (id: string) => void;
  openSettings: () => void;
  back: () => void;
};

// A missing provider means Cloud compatibility. A failure inside a provider
// must remain a Mobile error; consumers never switch adapters on failure.
export const MobileUiContext = createContext<MobileUi | null>(null);
export const useMobileUi = () => useContext(MobileUiContext);
