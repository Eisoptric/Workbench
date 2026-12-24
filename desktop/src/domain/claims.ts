// What the records say of the figures in a text, in the words the interface shows. The runtime finds the figures and looks for
// them; `docs/research-contract.md` has the shape of its answer.
import { t } from "./i18n.ts";

/** A number of the records: what it is, of which run, and which part of it. */
export interface RecordedNumber {
  is: "mean" | "average" | "estimate" | "paired" | "count" | "difference" | "change" | "ratio" | "metric" | "output" | "setting" | "log";
  name: string;
  part?: string;
  run: string;
  /** The run it is compared with. */
  other?: string;
  model?: string;
  value: number;
}

/**
 * One figure of a text, and where the records have it: in a run the text is about, only in another, or nowhere. One that is
 * "aside" was found only where a figure that was made up could be too: a setting, a log, or one of very many numbers.
 */
export interface CheckedFigure {
  text: string;
  context: string;
  found: "here" | "elsewhere" | "aside" | "nowhere";
  as?: RecordedNumber;
  /** The result that comes closest to a figure that is nowhere. */
  nearest?: RecordedNumber;
}

/** The answer to a check of a text. */
export interface CheckedText {
  /** The runs the text names, and how many were looked at in all. */
  named: string[];
  looked: number;
  problems: { run: string; problem: "unknown" | "unreadable" | "going" | "not_completed" | "samples_changed" | "inputs_changed" }[];
  /** Each run's experiment, for the runs of the figures below. */
  experiments: Record<string, { id: string; title: string }>;
  counts: { here: number; elsewhere: number; aside: number; nowhere: number };
  figures: CheckedFigure[];
  /** How many figures past the most that are looked for were left out. */
  more: number;
  /** Decimals and percentages that were not looked for, as they read as settings, versions, limits or amounts. */
  passed?: string[];
  /** What was not read, where a figure may still be: runs of which only the sums were, files, comparisons, and other runs. */
  unread: { runs: number; files: number; comparisons: number; others: number };
}

/** Whether a text states anything a check would look for. The runtime decides what is a figure; this only spares a button. */
export function hasFigures(text: string): boolean {
  const prose = text.replace(/```[\s\S]*?```/g, "");
  return /\d[.,]\d|\d\s?\\?[%％]|\d\s*\/\s*\d|\d+ (?:out )?of (?:the )?\d|\bn\s*[=＝]\s*\d/.test(prose) || /\d\s*(?:(?:percentage )?points?\b|pp\b|[個个]?百分[點点]|倍|(?:[a-z-]+ )?(?:samples|examples|items|questions|problems|prompts|pairs)\b|[個个]?(?:樣本|样本|例子|題目|题目)|[題题筆笔])/i.test(prose);
}

/** What a number of the records is, without its run. */
export function describedNumber(number: RecordedNumber): string {
  const { name, part = "" } = number;
  switch (number.is) {
    case "mean":
      return t("mean of {score}", { score: name });
    case "average": {
      const runs = /\d+/.exec(part)?.[0] ?? "";
      return part.startsWith("deviation") ? t("standard deviation of {score} between {count} runs", { score: name, count: runs }) : t("average of {score} over {count} runs", { score: name, count: runs });
    }
    case "estimate":
      return part === "mean" ? t("planned estimate of {score}", { score: name }) : t("end of the planned interval of {score}", { score: name });
    case "paired":
      return t("{score} compared sample by sample ({part})", { score: name, part: pairedPart(part) });
    case "count":
      if (name === "samples") return t("number of samples");
      if (name === "errors") return t("samples with an error");
      if (part === "total") return t("samples that had {score}", { score: name });
      if (part === "rest") return t("samples that did not have {score}", { score: name });
      return t("samples counted for {score}", { score: name });
    case "difference":
      return t("difference in {score}", { score: name });
    case "change":
      return t("relative change in {score}", { score: name });
    case "ratio":
      return t("ratio of {score}", { score: name });
    case "metric":
      return t("{metric} in training ({part})", { metric: name, part: metricPart(part) });
    case "output":
      return part ? `${name} · ${part}` : name;
    case "setting":
      return t("setting {name}", { name });
    case "log":
      return t("printed in its log");
  }
}

/** Which of a comparison's numbers it is. A field the interface has no word for goes by its own name. */
function pairedPart(part: string): string {
  const words: Record<string, string> = {
    paired: t("pairs"),
    improved: t("Improved"),
    regressed: t("Regressed"),
    unchanged: t("Unchanged"),
    meanDelta: t("mean difference"),
  };
  return words[part] ?? (part.startsWith("interval95") ? t("95% interval") : part);
}

/** Which point of a training curve it is. */
function metricPart(part: string): string {
  const words: Record<string, string> = { first: t("first"), last: t("last"), lowest: t("lowest"), highest: t("highest") };
  return words[part] ?? part;
}

/** A number as the records have it, short enough to read beside the text's own. */
export function shownValue(value: number): string {
  return String(Number(value.toPrecision(4))).replace("-", "−");
}

/** What the check came to, in a sentence. */
export function checkedSummary({ counts, figures }: CheckedText): string {
  if (!figures.length) return t("There are no results to look for in this text.");
  if (counts.here === figures.length) return figures.length === 1 ? t("The one figure is in the records.") : t("All {count} figures are in the records.", { count: figures.length });
  return t("{found} of {count} figures are in the records.", { found: counts.here, count: figures.length });
}

/** Why a run the text names cannot stand for its results. */
export function problemOfRun(problem: CheckedText["problems"][number]["problem"]): string {
  const words: Record<CheckedText["problems"][number]["problem"], string> = {
    unknown: t("This project has no such run."),
    unreadable: t("Its record cannot be read."),
    going: t("It has not ended yet."),
    not_completed: t("It did not complete."),
    samples_changed: t("Its samples changed after it ended."),
    inputs_changed: t("Its inputs changed while it ran."),
  };
  return words[problem];
}

/** What was not read, in words, or nothing when all of it was. */
export function unreadText({ unread }: CheckedText): string {
  const parts = [
    unread.runs ? t("{count} runs, of which only the sums were read", { count: unread.runs }) : "",
    unread.files ? t("{count} files its runs wrote", { count: unread.files }) : "",
    unread.comparisons ? t("{count} comparisons of its runs", { count: unread.comparisons }) : "",
    unread.others ? t("{count} other runs", { count: unread.others }) : "",
  ].filter(Boolean);
  return parts.length ? t("Not looked through, so a figure may still be there: {parts}.", { parts: parts.join(t("; ")) }) : "";
}

/** How many of the numbers that were passed over are named. */
const PASSED_NAMED = 8;

/** What the check passed over, in words, or nothing when that is nothing: one of them may be a result all the same. */
export function passedText({ passed = [] }: CheckedText): string {
  if (!passed.length) return "";
  const named = passed.slice(0, PASSED_NAMED).join(", ");
  const list = passed.length > PASSED_NAMED ? t("{list} and {count} more", { list: named, count: passed.length - PASSED_NAMED }) : named;
  return t("Not looked for, as they read as settings, versions, limits or amounts: {list}.", { list });
}
