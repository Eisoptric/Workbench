import { SCREENS, type Screen } from "../../domain/workbench.js";

export { SCREENS, type Screen };

/** Where the app reopens; losing this loses no research. */
export function rememberedScreen(): Screen {
  try {
    const saved = localStorage.getItem("workbench-screen");
    return SCREENS.find((screen) => screen === saved) ?? "Home";
  } catch {
    return "Home";
  }
}

export function rememberScreen(screen: Screen): void {
  try {
    localStorage.setItem("workbench-screen", screen);
  } catch {
    // Only where the app reopens.
  }
}

import { t } from "../../domain/i18n.js";
export const subLabels = {
  handoff: t("Handoff"),
  map: t("Research map"),
  lab: t("Analysis lab"),
  compute: t("Compute"),
  peer: t("Peer review"),
  study: t("Autopilot"),
  outputs: t("Deliverables"),
  library: t("Literature"),
  figures: t("Figures"),
  manuscript: t("LaTeX"),
  replay: t("Replay"),
  trials: t("Ablations"),
  monitor: t("Remote runs"),
};
