import { figureTicks, fitNames, textWidth, type Chart } from "./figure.ts";

/** One run behind a report, in the words the page shows. */
export interface PageRun {
  id: string;
  name: string;
  status: string;
  samples: string;
  scores: string[];
  /** Whether its samples are those it was sealed with, and whether it read what its version froze. */
  checks: { text: string; ok: boolean }[];
}

/** A picture on the page: a drawing made here, or an image as a data address. */
export type PagePicture = { svg: string; caption: string } | { image: string; caption: string };

/** The page's own words, in the language of the interface. */
export interface PageWords {
  language: string;
  kind: string;
  figures: string;
  runs: string;
  runsNote: string;
  columns: { run: string; status: string; samples: string; scores: string; checks: string };
  footer: string;
}

/**
 * The mean scores of a run that a page has room for, by model, and how many it leaves out. Of the steps of one training
 * run the last come first: they are what a report is about.
 */
export function pageScores<M extends { modelId: string | null; scores: Record<string, { mean: number | null }> }>(models: readonly M[], room: number): { shown: { model: M; name: string; mean: number }[]; more: number } {
  const series = models.length > 1 && new Set(models.map((model) => (model.modelId ?? "").replace(/\d+/g, "#"))).size === 1;
  const all = (series ? [...models].reverse() : models).flatMap((model) =>
    Object.entries(model.scores).flatMap(([name, { mean }]) => (typeof mean === "number" ? [{ model, name, mean }] : [])),
  );
  return { shown: all.slice(0, room), more: Math.max(0, all.length - room) };
}

/** Text as it stands in a page. */
export function escaped(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** A report's text without a first heading that only repeats its title, which the page has already. */
export function withoutTitle(body: string, title: string): string {
  const first = /^\s*#[ \t]+(.+?)[ \t]*#*[ \t]*(?:\n|$)/.exec(body);
  return first && first[1] === title.trim() ? body.slice(first[0].length) : body;
}

/**
 * A saved figure drawn again from its estimates alone: each mean with its interval. The dots of single samples are not in
 * a saved figure, and not here either. Nothing for one that holds no estimates.
 */
export function estimatesSvg(chart: Chart): string {
  const points = (chart.estimates ?? []).filter((point) => Number.isFinite(point.mean));
  if (!points.length) return "";
  const color = /^#[0-9a-f]{6}$/i.test(chart.color) ? chart.color : "#23407a";
  const values = points.flatMap((point) => [point.mean, ...(chart.interval && point.ci ? point.ci : [])]);
  const [low, high] = [Math.min(...values, 0), Math.max(...values, 0)];
  const y = (value: number) => Math.round((283 - (207 * (value - low)) / (high - low || 1)) * 10) / 10;
  const slot = 544 / points.length;
  const x = (index: number) => Math.round((76 + slot * (index + 0.5)) * 10) / 10;
  const names = fitNames(points.map((point) => point.name), slot, 16);
  const title = chart.title || chart.metric;
  const text = (at: number, height: number, size: number, words: string, more = "") => `<text x="${at}" y="${height}" font-size="${size}"${more}>${escaped(words)}</text>`;
  const ticks = figureTicks(low, high).map(({ value, text: words }) => `<path d="M76,${y(value)}H620" stroke="${value ? "#e5dfd4" : "#8a7f6e"}"/>${text(66, y(value) + 5.5, 15, words, ' text-anchor="end" fill="#5e5446"')}`);
  const marks = points.map((point, index) => {
    const at = x(index);
    const interval = chart.interval && point.ci ? `<path d="M${at},${y(point.ci[0])}V${y(point.ci[1])}M${at - 8},${y(point.ci[0])}h16M${at - 8},${y(point.ci[1])}h16" stroke="${color}" stroke-width="2" fill="none"/>` : "";
    const name = index % names.every ? "" : text(at, 306, names.size, names.names[index], ' text-anchor="middle"') + text(at, 324, 13, `n = ${point.n.toLocaleString("en-US")}`, ' text-anchor="middle" fill="#5e5446"');
    return `${interval}<circle cx="${at}" cy="${y(point.mean)}" r="6" fill="${color}" stroke="#fff" stroke-width="1.5"/>${name}`;
  });
  return `<svg viewBox="0 0 640 344" xmlns="http://www.w3.org/2000/svg" role="img" font-family="Helvetica, Arial, sans-serif" fill="#1f1a14"><rect width="640" height="344" fill="#fff"/>${text(24, 34, Math.min(19, 590 / (textWidth(title) || 1)), title, ' font-weight="600"')}${chart.title && chart.metric ? text(24, 54, 15, chart.metric, ' fill="#5e5446"') : ""}${ticks.join("")}${marks.join("")}</svg>`;
}

const STYLE = `:root{color-scheme:light dark;--ink:#1f1a14;--quiet:#5e5446;--line:#e5dfd4;--ground:#faf9f5;--card:#f0eee6;--accent:#23407a;--good:#1d6b4f;--wait:#8a5a12}
@media(prefers-color-scheme:dark){:root{--ink:#eee6d6;--quiet:#b3a992;--line:#45423c;--ground:#262624;--card:#30302e;--accent:#8fa8e0;--good:#7fc4a4;--wait:#d9a95c}}
*{box-sizing:border-box}body{margin:0;background:var(--ground);color:var(--ink);font:16px/1.65 ui-sans-serif,system-ui,-apple-system,"Segoe UI","PingFang TC","Microsoft JhengHei",sans-serif}
main{max-width:760px;margin:0 auto;padding:56px 24px 72px;overflow-wrap:anywhere}header{border-bottom:1px solid var(--line);margin-bottom:28px;padding-bottom:20px}
h1{font:600 30px/1.25 Georgia,"Times New Roman","Songti TC",serif;margin:6px 0 0}h2,h3{font-weight:600;line-height:1.35;margin:36px 0 10px}h2{font-size:21px}h3{font-size:18px}h4,h5,h6{font-size:16px;margin:26px 0 8px}
p,ul,ol,pre,table,blockquote,figure{margin:0 0 16px}a{color:var(--accent)}code{font:13.5px/1.5 ui-monospace,Menlo,Consolas,monospace;background:var(--card);border-radius:4px;padding:1px 4px}
pre{background:var(--card);border-radius:8px;padding:12px 14px;overflow-x:auto}pre code{background:none;padding:0}blockquote{border-left:3px solid var(--line);color:var(--quiet);padding-left:14px}
.wide{overflow-x:auto}table{border-collapse:collapse;font-size:14px;width:100%}th,td{border-bottom:1px solid var(--line);padding:7px 14px 7px 0;text-align:left;vertical-align:top}th{color:var(--quiet);font-weight:500}
figure img,figure svg{background:#fff;border:1px solid var(--line);border-radius:8px;display:block;height:auto;max-width:100%;width:100%}figure img{width:auto}figcaption,.quiet,footer{color:var(--quiet);font-size:13px}
.ok{color:var(--good)}.look{color:var(--wait)}footer{border-top:1px solid var(--line);margin-top:44px;padding-top:16px}
@media print{main{max-width:none;padding:0}a{color:inherit}pre,figure,tr{break-inside:avoid}}`;

/**
 * One report as a page of its own: it opens in any browser, loads nothing from anywhere and runs nothing. `body` is markup
 * already made from the report's text.
 */
export function reportPage(page: { title: string; date: string; body: string; pictures: PagePicture[]; runs: PageRun[]; words: PageWords }): string {
  const { words } = page;
  const pictures = page.pictures.map((picture) => `<figure>${"svg" in picture ? picture.svg : `<img src="${escaped(picture.image)}" alt="${escaped(picture.caption)}">`}<figcaption>${escaped(picture.caption)}</figcaption></figure>`);
  const rows = page.runs.map((run) => `<tr><td>${escaped(run.name)}<br><code>${escaped(run.id)}</code></td><td>${escaped(run.status)}</td><td>${escaped(run.samples)}</td><td>${run.scores.map(escaped).join("<br>")}</td><td>${run.checks.map((check) => `<span class="${check.ok ? "ok" : "look"}">${escaped(check.text)}</span>`).join("<br>")}</td></tr>`);
  const heads = Object.values(words.columns).map((name) => `<th scope="col">${escaped(name)}</th>`);
  return [
    `<!doctype html><html lang="${escaped(words.language)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`,
    // Nothing is fetched and nothing runs, whatever a report or a file name says.
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`,
    `<title>${escaped(page.title)}</title><style>${STYLE}</style></head><body><main>`,
    `<header><div class="quiet">${escaped(words.kind)} · ${escaped(page.date)}</div><h1>${escaped(page.title)}</h1></header>`,
    `<article>${page.body}</article>`,
    pictures.length ? `<section><h2>${escaped(words.figures)}</h2>${pictures.join("")}</section>` : "",
    rows.length ? `<section><h2>${escaped(words.runs)}</h2><p class="quiet">${escaped(words.runsNote)}</p><div class="wide"><table><thead><tr>${heads.join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div></section>` : "",
    `<footer>${escaped(words.footer)}</footer></main></body></html>`,
  ].join("");
}
