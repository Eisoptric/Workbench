import type { Plan } from "../../application/study.js";
import { useState } from "react";
import { paperOf, type EvidenceSet } from "../../domain/studio.js";
import type { ExperimentDraft, FrozenVersion } from "../../domain/research.js";
import type { ScreenProps } from "../shell/ScreenSwitch.js";
import { messageOf } from "../ui/Parts.js";

export const views = [
  "study",
  "library",
  "map",
  "lab",
  "trials",
  "compute",
  "monitor",
  "figures",
  "manuscript",
  "peer","handoff",
  "outputs",
  "replay",
] as const;
export type View = (typeof views)[number];
export type StudioProps = ScreenProps & {
  records: EvidenceSet & { experiments: ExperimentDraft[]; versions: FrozenVersion[] };
  refresh: () => Promise<void>;
  show: (view: View) => void;
  prepare: (question: string, notes: string, literature?: boolean) => void;
  prepared?: Plan;
};

/** Shared action guard for asynchronous writes and runs. */
export function useAction(notify: ScreenProps["notify"]) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function act(work: () => Promise<string | void>) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      setNotice((await work()) || "");
    } catch (error) {
      notify(messageOf(error));
    } finally {
      setBusy(false);
    }
  }
  return { act, busy, notice };
}

export const papersOf = (records: EvidenceSet) =>
  records.entries.flatMap((entry) => {
    const paper = paperOf(entry);
    return paper ? [{ entry, paper }] : [];
  });
