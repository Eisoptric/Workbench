import type { SampleLine } from "./research.js";

export interface Chart {
  caption?: string;
  estimates?: { name: string; n: number; mean: number; ci: number[] | null }[];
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
    const score = sample.scores?.[metric];
    if (sample.error || typeof score !== "number" || !Number.isFinite(score)) continue;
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
