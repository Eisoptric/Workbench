import type { Plan } from "../../application/study.js";
import { useState } from "react";
import { locale } from "../../application/language.js";
import { t } from "../../domain/i18n.js";
import { paperOf, type Entry, type EvidenceSet } from "../../domain/studio.js";
import type { ExperimentDraft, FrozenVersion, ResearchArtifact } from "../../domain/research.js";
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

/** A run by the name of its experiment, or by its id when that experiment is not here. */
export function runTitle(records: Pick<StudioProps["records"], "runs" | "experiments">, id: string): string {
  const run = records.runs.find((r) => r.id === id);
  return records.experiments.find((e) => e.id === run?.experimentId)?.title ?? id;
}

/** The end of an id, which is where two of them differ. */
export const shortId = (id: string): string => id.slice(-8);

/** A frozen version by its experiment's name and its number, or by its id when it is not here. */
export function versionTitle(records: Pick<StudioProps["records"], "versions" | "experiments">, id: string): string {
  const version = records.versions.find((v) => v.id === id);
  const title = records.experiments.find((e) => e.id === version?.experimentId)?.title;
  return title && version ? title + " · v" + version.number : id;
}

/** The day something happened, for a heading over the times of that day. */
export function dayOf(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return date.toLocaleDateString(locale === "zh-Hant" ? "zh-Hant-TW" : undefined, { weekday: "long", month: "long", day: "numeric", year });
}

/** How many there are, beside a heading in the title face. */
export const COUNT = "font-sans text-xs font-normal text-muted-foreground tabular-nums";

/** What each kind of saved document is called. */
export const ENTRY_LABELS: Record<Entry["kind"], string> = {
  plan: t("Plan"),
  paper: t("Paper"),
  figure: t("Figure"),
  review: t("Review"),
  report: t("Report"),
};

/** What each kind of analysis output is called. */
export const ARTIFACT_LABELS: Record<ResearchArtifact["kind"], string> = {
  figure: t("Figure"),
  json: t("Analysis JSON"),
  notebook: t("Notebook snapshot"),
  document: t("Document"),
  reference: t("External or large-file reference"),
};

/** What a reader made of a paper's support for the claim. */
export const SUPPORT_LABELS: Record<string, string> = {
  unread: t("Not assessed"),
  supports: t("Supports"),
  contradicts: t("Contradicts"),
  unclear: t("Unclear"),
};

/** What the registry said about a paper's DOI; nothing until it has been asked. */
export const CHECK_LABELS: Record<string, string> = {
  "": t("DOI not checked"),
  registered: t("DOI registered"),
  matched: t("DOI matches"),
  mismatch: t("DOI does not match"),
  unknown: t("DOI not found"),
};

/** How a turn of the assistant, or one step of it, went. */
export function turnLabel(status: string): string {
  if (status === "completed") return t("Completed");
  if (status === "failed") return t("Failed");
  if (status === "cancelled") return t("Stopped");
  if (status === "denied") return t("Denied");
  if (status === "waiting_approval") return t("Waiting for approval");
  if (status === "sleeping") return t("Waiting");
  return ["running", "queued", "starting"].includes(status) ? t("Running") : status;
}
