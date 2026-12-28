import { scoreNumber, type SampleLine } from "./research.ts";
import { axisTicks } from "./training-series.ts";

export interface Chart {
  caption?: string;
  /** `name` is the model's own, as it stands in the figure; `id` is what its samples call it. */
  estimates?: { id?: string; name: string; n: number; mean: number; ci: number[] | null }[];
  samplesSha256?: string;
  method?: string;
  title: string;
  metric: string;
  runId: string;
  versionId: string;
  color: string;
  dashed: boolean;
  interval: boolean;
  raw: boolean;
  wide: boolean;
  annotation: string;
  point: number;
  box?: number[];
}

/** Points with the same model form one group. Missing scores and failed samples are never zeroes. */
export function estimate(samples: SampleLine[], metric: string) {
  const groups = new Map<string, Map<string, number[]>>();
  for (const sample of samples) {
    const score = scoreNumber(sample.scores?.[metric]);
    if (sample.error || score === null) continue;
    const name = sample.modelId ?? "—";
    if (!groups.has(name)) groups.set(name, new Map());
    const group = groups.get(name)!;
    const id = sample.sampleId;
    if (!group.has(id)) group.set(id, []);
    group.get(id)!.push(score);
  }
  return [...groups].map(([name, trials]) => {
    const values = [...trials.values()].map((scores) => scores.reduce((a, b) => a + b, 0) / scores.length);
    const n = values.length;
    const mean = values.reduce((a, b) => a + b, 0) / n;
    const half = n > 1 ? 1.96 * Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (n * (n - 1))) : null;
    return { name, values, n, mean, half };
  });
}

/** Names for models that stand side by side. Two of the same name are told apart by the end of their ids. */
export function distinctNames(names: string[], ids: string[]): string[] {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return names.map((name, index) => (counts.get(name) === 1 ? name : name + " " + ids[index].slice(-6)));
}

/** What the names have in common, said once, and what is left to stand under each point. */
export function sharedName(names: string[]): { shared: string; own: string[] } {
  const first = names[0] ?? "";
  if (names.length < 2) return { shared: "", own: names.map((name) => name.trim()) };
  let common = first.length;
  for (const name of names.slice(1)) {
    let at = 0;
    const end = Math.min(common, name.length);
    while (at < end && first[at] === name[at]) at += 1;
    common = at;
  }
  const ownBefore = Math.min(...names.map((name) => name.trimEnd().length));
  let length = 0;
  // Whole words only: up to a space or a slash, or a hyphen inside a name and not the sign of a number.
  for (const mark of first.matchAll(/[\s/:]|[\p{L}\p{N}][-_@]/gu)) {
    const at = mark.index + mark[0].length;
    if (at > common || at >= ownBefore) break;
    length = at;
  }
  return { shared: first.slice(0, length).replace(/[\s/:_@,(·-]+$/, ""), own: names.map((name) => name.slice(length).trim()) };
}

/** One character's approximate width in ems. */
function letterWidth(letter: string): number {
  return /[\u1100-\uffdc]/.test(letter) ? 1 : /[-ijlrtfI.,:;|'!()[\]/· ]/.test(letter) ? 0.3 : /[mwMW@%…]/.test(letter) ? 0.88 : /[A-Z]/.test(letter) ? 0.7 : 0.56;
}

/** About how wide a text is, in ems of a plain sans: a figure is laid out before there is anything to measure it with. */
export function textWidth(text: string): number {
  let width = 0;
  for (const letter of text) width += letterWidth(letter);
  return width;
}

/** A name in two lines, broken after one of its own marks, where the longer of the two is shortest. */
function inTwoLines(name: string): string {
  const width = textWidth(name);
  let left = 0;
  let before = 0;
  let best = 0;
  let bestWidth = Infinity;
  for (const mark of name.matchAll(/[-/_@:\s]+/g)) {
    const at = mark.index + mark[0].length;
    left += textWidth(name.slice(before, at));
    before = at;
    if (at < name.length && Math.max(left, width - left) < bestWidth) {
      best = at;
      bestWidth = Math.max(left, width - left);
    }
  }
  return best ? name.slice(0, best).trimEnd() + "\n" + name.slice(best) : name;
}

/**
 * How the names under the points are written so that none runs into the next, with `room` from one point to the next:
 * on two lines when there are two, a little smaller, then cut short, and in a crowd only every second or third.
 */
export function fitNames(given: string[], room: number, size: number, lines: 1 | 2 = 1): { size: number; every: number; names: string[] } {
  const gap = 8;
  const names = lines === 1 ? given : given.map((name) => (textWidth(name) * size * 0.8 > room - gap ? inTwoLines(name) : name));
  const widest = Math.max(...names.flatMap((name) => name.split("\n").map(textWidth)), 1);
  const fitted = Math.min(size, Math.max(size * 0.8, (room - gap) / widest));
  const every = Math.ceil((Math.min(widest, 2.8) * fitted + gap) / room);
  const most = (room * every - gap) / fitted;
  const cut = (name: string) => {
    const letters: string[] = [];
    const ellipsis = letterWidth("…");
    let width = 0;
    for (const letter of name) {
      const next = letterWidth(letter);
      if (width + next + ellipsis > most) break;
      letters.push(letter);
      width += next;
    }
    return letters.join("").replace(/[\s._-]+$/, "") + "…";
  };
  // A hair over is the estimate's own error, not a name that is too long.
  const written = (line: string) => (textWidth(line) > most + 0.01 ? cut(line) : line);
  return { size: fitted, every, names: names.map((name) => name.split("\n").map(written).join("\n")) };
}

/** How a figure draws its means beside intervals of these heights: one size of dot, small enough to show between the ends of each, and
 * the height under which an interval disappears behind the smallest dot. */
export function meanDot(heights: number[]): { radius: number; hidden: number } {
  const smallest = 2.5;
  const hidden = 2 * smallest;
  const shown = heights.filter((height) => height >= hidden).map((height) => height / 2 - 2);
  return { radius: Math.max(smallest, Math.min(5, ...shown)), hidden };
}

/**
 * The round values a figure has a line at, and what is written beside each. The range is the data's own and is not rounded
 * outwards, so that a region marked in a saved figure keeps its place.
 */
export function figureTicks(low: number, high: number): { value: number; text: string }[] {
  const values = axisTicks(low, high, 5).filter((value) => value >= low && value <= high);
  const sizes = values.map(Math.abs).filter(Boolean);
  const powers = sizes.some((size) => size < 1e-4 || size >= 1e6);
  const digits = powers ? 0 : Math.max(0, ...sizes.map((size) => (String(size).split(".")[1] ?? "").length));
  const written = (size: number) => (powers ? size.toExponential() : size.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }));
  // A minus as long as a plus, the same decimals for all, and none for zero.
  return values.map((value) => ({ value, text: value ? (value < 0 ? "−" : "") + written(Math.abs(value)).replace("-", "−").replace("+", "") : "0" }));
}

/** Only data properties are restored. No saved SVG or model-authored code is executed. */
export function chartOf(text: string): Chart | null {
  try {
    const item = JSON.parse(text);
    if (
      ["title", "metric", "runId", "versionId", "annotation", "color"].some((k) => typeof item[k] !== "string") ||
      !/^#[0-9a-f]{6}$/i.test(item.color) ||
      !/^[\w-]+$/.test(item.runId) ||
      !Number.isSafeInteger(item.point) ||
      !["interval", "dashed", "wide", "raw"].every((key) => typeof item[key] === "boolean")
    )
      return null;
    if (
      item.box !== undefined &&
      (!Array.isArray(item.box) ||
        item.box.length !== 4 ||
        item.box.some((v: unknown) => typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 640))
    )
      return null;
    return item;
  } catch {
    return null;
  }
}

/** A minimal one-page PDF. The supplied JPEG fills the chosen physical column width at 600 dpi. */
export function printPdf(jpeg: Uint8Array, width: number, height: number) {
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  function push(content: string | Uint8Array) {
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    chunks.push(bytes);
    size += bytes.length;
  }
  function start() {
    offsets.push(size);
    push(offsets.length + " 0 obj\n");
  }
  const w = (width * 72) / 600,
    h = (height * 72) / 600;
  push("%PDF-1.4\n");
  start();
  push("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  start();
  push("<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n");
  start();
  push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`);
  start();
  push(
    `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
  );
  push(jpeg);
  push("\nendstream\nendobj\n");
  const draw = `q ${w} 0 0 ${h} 0 0 cm /Im Do Q\n`;
  start();
  push(`<< /Length ${draw.length} >>\nstream\n${draw}endstream\nendobj\n`);
  const table = size;
  push("xref\n0 6\n0000000000 65535 f \n");
  for (const offset of offsets) push(String(offset).padStart(10, "0") + " 00000 n \n");
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`);
  const result = new Uint8Array(size);
  let at = 0;
  for (const bytes of chunks) {
    result.set(bytes, at);
    at += bytes.length;
  }
  return result;
}

/** Set the PNG pHYs chunk to the same 600 dpi used for the PDF and recompute its CRC. */
export function printPng(bytes: Uint8Array) {
  const chunk = new Uint8Array(21);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk.set([112, 72, 89, 115], 4);
  view.setUint32(8, 23622);
  view.setUint32(12, 23622);
  chunk[16] = 1;
  let crc = 0xffffffff;
  for (const byte of chunk.slice(4, 17)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(17, crc ^ 0xffffffff);
  const source = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 8; i + 12 <= bytes.length; i += 12 + source.getUint32(i)) {
    const type = source.getUint32(i + 4);
    if (type === 0x70485973) {
      bytes.set(chunk, i);
      return bytes;
    }
    if (type === 0x49444154) {
      const result = new Uint8Array(bytes.length + 21);
      result.set(bytes.slice(0, i));
      result.set(chunk, i);
      result.set(bytes.slice(i), i + 21);
      return result;
    }
  }
  throw new Error("Invalid PNG");
}

/** Never substitute a Gaussian interval for a declared paired estimator, including on incomplete data. */
export function figureResult(samples: SampleLine[], metric: string, run?: import("./research.js").ExperimentRun, declared?: string) {
  const groups = estimate(samples, metric);
  const check = run?.analysisCheck;
  const spec = check?.spec;
  const planned = metric === (declared ?? spec?.score);
  const primary =
    planned &&
    spec?.method === "paired-mean-python-choices" &&
    spec.unit === "pair" &&
    spec.score === metric &&
    check &&
    ["matched", "mismatch", "recomputed"].includes(check.state) &&
    run?.status === "completed" &&
    run.sealIntact !== false &&
    groups.length === 1 &&
    groups[0].n === spec.count &&
    samples.length === spec.count &&
    run.samples === spec.count &&
    typeof check.mean === "number" &&
    Number.isFinite(check.mean) &&
    Array.isArray(check.ci) &&
    check.ci.length === 2 &&
    check.ci.every(Number.isFinite) &&
    check.ci[0] <= check.ci[1] &&
    Array.isArray(spec.quantiles) &&
    spec.quantiles.length === 2 &&
    spec.quantiles.every(Number.isFinite);
  const points = groups.map((p) => {
    const mean = primary ? check!.mean! : p.mean;
    const ci = primary ? check!.ci! : planned || p.half === null ? null : [mean - p.half, mean + p.half];
    return { ...p, mean, half: planned ? null : p.half, ci };
  });
  const method = primary ? "paired-bootstrap" : planned ? "unverified" : "normal";
  const caption = primary
    ? "Paired bootstrap · p " + spec!.quantiles.join(" / ") + " · B=" + spec!.resamples + " · seed=" + spec!.seed
    : planned
      ? "No verified interval"
      : "95% CI (normal approximation)";
  return { points, method, caption, claimMismatch: !!primary && check?.state === "mismatch" };
}
