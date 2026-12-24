import { reviewHeader } from "./audit.ts";
import type { ExperimentRun, Finding, ResearchEvent, ResearchArtifact, ResearchRecord } from "./research.js";
import type { Run } from "./model.js";

/** Portable project data never contains permission to resume an agent or execute code. */
export interface Entry extends ResearchRecord {
  title: string;
  kind: "plan" | "paper" | "figure" | "review" | "report";
  content: string;
}

export type Citation = { title: string; doi: string; authors: string; year: string; venue: string };
export type Paper = Citation & {
  dataset?: string;
  method?: string;
  metric?: string;
  result?: string;
  limits?: string;
  cites?: string;
  key: string;
  path: string;
  page: number;
  quote: string;
  claim: string;
  checked: string;
  support: string;
};

/** Normalize identifiers copied from publishers, preserving meaningful punctuation. */
export function doiOf(value: string) {
  return value
    .trim()
    .replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/i, "")
    .toLowerCase();
}

/** Drop Markdown link delimiters and sentence punctuation without cutting balanced parentheses inside a DOI. */
export function reportDois(report: string) {
  const identifiers = new Set<string>();
  for (const [match] of report.matchAll(/\b10\.\d{4,9}\/[-._;()/:a-zA-Z0-9]+/g)) {
    const doi = doiOf(match).replace(/[.;]+$/, "");
    let depth = 0;
    let end = doi.length;
    for (let i = 0; i < doi.length; i++) {
      if (doi[i] === "(") depth++;
      if (doi[i] === ")" && --depth < 0) {
        end = i;
        break;
      }
    }
    const id = doi.slice(0, end).replace(/[.;]+$/, "");
    if (!id.endsWith("/")) identifiers.add(id);
  }
  return identifiers;
}

/** Imported records may come from an older or malformed project. Treat their text as data. */
export function paperOf(entry: Entry): Paper | null {
  if (entry.kind !== "paper") return null;
  try {
    const item = JSON.parse(entry.content);
    if (
      ["title", "doi", "authors", "year", "venue", "key", "path", "quote", "claim", "checked", "support"].some(
        (name) => typeof item[name] !== "string",
      )
    )
      return null;
    if (
      ["dataset", "method", "metric", "result", "limits", "cites"].some((key) => item[key] !== undefined && typeof item[key] !== "string")
    )
      return null;
    if (!Number.isSafeInteger(item.page) || item.page < 1 || !/^[a-zA-Z][\w-]*$/.test(item.key)) return null;
    return item;
  } catch {
    return null;
  }
}

/** Compare the registered work, not just the existence of a DOI. */
export function sameWork(paper: Citation, registered: Citation) {
  const clean = (text: string) =>
    text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
  return (
    Boolean(paper.doi && clean(paper.title)) &&
    doiOf(paper.doi) === doiOf(registered.doi) &&
    clean(paper.title) === clean(registered.title) &&
    (!paper.year || paper.year === registered.year)
  );
}

/** Read balanced braces as well as quotes in ordinary BibTeX records. Unsupported fields stay out. */
export function readBib(text: string): Citation[] {
  const records: Citation[] = [];
  const start = /@(\w+)\s*\{\s*[^,{}]+,/g;
  while (start.exec(text)) {
    const fields: Record<string, string> = Object.create(null);
    const field = /\s*,?\s*(\w+)\s*=\s*([{"]|\d+)/y;
    let pos = start.lastIndex;
    while (pos < text.length) {
      field.lastIndex = pos;
      const name = field.exec(text);
      if (!name) break;
      pos = field.lastIndex;
      let value = name[2];
      if (value === "{" || value === '"') {
        const from = pos;
        let depth = 1;
        while (depth && pos < text.length) {
          const c = text[pos++];
          if (c === "\\") pos++;
          else if (value === '"' && c === '"') depth--;
          else if (value === "{" && c === "{") depth++;
          else if (value === "{" && c === "}") depth--;
        }
        if (depth) break;
        value = text.slice(from, pos - 1).replace(/[{}]/g, "");
      }
      fields[name[1].toLowerCase()] = value.trim();
    }
    start.lastIndex = pos;
    if (fields.title)
      records.push({
        title: fields.title,
        authors: fields.author ?? "",
        year: fields.year ?? "",
        venue: fields.journal ?? fields.booktitle ?? "",
        doi: doiOf(fields.doi ?? ""),
      });
  }
  return records;
}

/** Use plain text fields. A downloaded title must never insert a TeX macro. */
export function texText(text: string) {
  return text.replace(
    /[\\{}$&#_^%~]/g,
    (c) =>
      (({ "\\": "\\textbackslash{}", "^": "\\textasciicircum{}", "~": "\\textasciitilde{}" }) as Record<string, string>)[c] ?? "\\" + c,
  );
}

export function bibliography(items: Paper[]) {
  return items
    .map(
      (p) =>
        `@misc{${p.key},\n${Object.entries({ title: p.title, author: p.authors, year: p.year, howpublished: p.venue, doi: p.doi })
          .filter(([, v]) => v)
          .map(([k, v]) => "  " + k + " = {" + texText(v) + "}")
          .join(",\n")}\n}`,
    )
    .join("\n\n");
}

/** Unresolved LaTeX references are distinct from claims that still need a human reading. */
export function missingCitations(text: string, papers: Paper[]) {
  const keys = new Set(papers.map((p) => p.key));
  const refs = [...text.matchAll(/\\(?:[a-zA-Z]*cite[a-zA-Z]*|Cite)\*?(?:\[[^\]]*\])*\{([^}]+)\}/g)].flatMap((m) =>
    m[1].split(",").map((v) => v.trim()),
  );
  return [...new Set(refs.filter((key) => key !== "*" && !keys.has(key)))];
}

export type EvidenceSet = {
  runs: ExperimentRun[];
  findings: Finding[];
  artifacts: ResearchArtifact[];
  entries: Entry[];
  events?: ResearchEvent[];
};

/** Generate a reproducible evidence appendix. Missing sources stay explicitly missing. */
export function evidenceReport(subject: string, records: EvidenceSet, narrative = "") {
  const runs = new Map(records.runs.map((run) => [run.id, run]));
  const lines = ["# " + subject, "", reviewHeader(records.runs, records.findings), "", narrative, "", "## Project findings and evidence"];
  for (const finding of records.findings) {
    lines.push("", "### " + finding.id + " · " + finding.kind + " · " + (finding.by ?? "person"), "", finding.text);
    if (!finding.runIds?.length && !finding.inspectionIds?.length) lines.push("- No linked run or inspection");
    for (const id of finding.runIds ?? []) {
      const run = runs.get(id);
      lines.push(
        run
          ? `- ${id} · ${run.versionId} · ${run.status} · n=${run.samples ?? "?"}${run.sealIntact === false ? " · SEAL CHANGED" : ""}`
          : "- Missing run " + id,
      );
    }
    for (const id of finding.inspectionIds ?? []) lines.push("- Inspection " + id);
  }
  lines.push("", "## Project outputs");
  for (const a of records.artifacts) lines.push(`- ${a.title} · ${a.runId ?? a.inspectionId ?? "external"} · ${a.sha256 ?? "no hash"}`);
  lines.push("", "## References and reading notes");
  for (const entry of records.entries) {
    const p = paperOf(entry);
    if (p)
      lines.push(
        `- [${p.key}] ${p.authors} (${p.year}) ${p.title}. ${p.doi} · metadata: ${p.checked || "unchecked"} · assessment: ${p.support}${p.path ? ` · ${p.path} p.${p.page}` : ""}${p.claim ? `\n  ${p.claim}` : ""}${p.quote ? `\n  ${p.quote}` : ""}`,
      );
  }
  return lines.join("\n");
}

/** Replay only recorded actions and outcomes, with no inferred actions or private model reasoning. */
export function story(records: EvidenceSet, turns: Run[]) {
  const events = [
    ...records.runs.flatMap((r) => [
      { at: r.createdAt, label: r.id, detail: r.versionId, run: r.id },
      { at: r.updatedAt, label: r.status, detail: r.id, run: r.id },
    ]),
    ...records.findings.map((f) => ({ at: f.updatedAt, label: f.kind, detail: f.text, run: f.runIds?.[0] })),
    ...records.artifacts.map((a) => ({ at: a.createdAt, label: a.kind, detail: a.title, run: a.runId })),
    ...(records.events ?? []).map((e) => ({
      at: e.at,
      label: e.kind,
      detail: e.kind === "integrity_changed" ? e.paths.join(", ") : e.kind === "refused" ? e.reason : e.path,
      run: null,
    })),
    ...records.entries.map((a) => ({ at: a.createdAt, label: a.kind, detail: a.title, run: null })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const chat = turns.flatMap((turn) => [
    { at: "", label: turn.id, detail: turn.input, run: null, turn: turn.id },
    ...turn.actions.map((step) => ({ at: "", label: step.toolId, detail: step.status, run: null, turn: turn.id })),
    ...(turn.checkpoint?.files ?? []).map((file) => ({
      at: "",
      label: file.path,
      detail: [file.before, file.after].join(" → "),
      run: null,
      turn: turn.id,
    })),
    { at: "", label: turn.status, detail: turn.output, run: null, turn: turn.id },
  ]);
  return { events: events.map((event) => ({ ...event, turn: "" })), chat };
}

/** Keep only the selected run lineage. A multi-run comparison needs all its arms. */
export function studyEvidence(records: EvidenceSet, runIds: Set<string>, references = ""): EvidenceSet {
  const dois = reportDois(references);
  return {
    runs: records.runs.filter((r) => runIds.has(r.id)),
    findings: records.findings.filter((f) => f.runIds?.length && f.runIds.every((id) => runIds.has(id))),
    artifacts: records.artifacts.filter((a) => a.runId && runIds.has(a.runId)),
    entries: records.entries.filter((e) => {
      const p = paperOf(e);
      return p && (dois.has(doiOf(p.doi)) || references.includes("[" + p.key + "]"));
    }),
  };
}

/** Retain every attachment, grouping only DOI siblings. Similar titles alone are not evidence of a common work. */
export function citationGroups(items: Citation[]) {
  const groups = new Map<string, Citation[]>();
  items.forEach((item, i) => {
    const key = doiOf(item.doi).replace(/\.s\d+$/i, "") || "#" + i;
    const group = groups.get(key) ?? [];
    if (doiOf(item.doi) === key) group.unshift(item);
    else group.push(item);
    groups.set(key, group);
  });
  return [...groups.values()];
}

/** Offer visible Markdown files as drafts, apart from the reports already registered as artifacts. */
export function manuscriptPaths(paths: string[], artifacts: ResearchArtifact[]) {
  const saved = new Set(artifacts.filter((a) => a.packaged).map((a) => a.sourcePath));
  return paths.filter(
    (path) =>
      /\.md$/i.test(path) &&
      !saved.has(path) &&
      !path.split("/").some((s) => s.startsWith(".")) &&
      !/^(?:README(?:_ZH)?|AGENTS|CLAUDE|CHANGELOG)\.md$/i.test(path),
  );
}

/** Accept ordinary Zotero CSL JSON. Preserve the distinction between a work and a checked source. */
export function readCsl(content: string): Citation[] {
  const rows = JSON.parse(content);
  if (!Array.isArray(rows)) throw new Error("Expected a CSL JSON array");
  return rows
    .filter((r) => typeof r?.title === "string" && r.title.trim())
    .slice(0, 500)
    .map((r) => ({
      title: r.title,
      doi: doiOf(typeof r.DOI === "string" ? r.DOI : ""),
      year: String(r.issued?.["date-parts"]?.[0]?.[0] ?? ""),
      venue: String(r["container-title"] ?? ""),
      authors: Array.isArray(r.author)
        ? r.author.map((a: Record<string, string>) => a?.literal || [a?.given, a?.family].filter(Boolean).join(" ")).join(" and ")
        : "",
    }));
}

/** Atom is parsed as XML only; no embedded markup is rendered or fetched. */
export function arxivEntries(xml: string): Citation[] {
  if (/<!DOCTYPE/i.test(xml)) throw new Error("Unexpected XML declaration");
  const feed = new DOMParser().parseFromString(xml, "application/xml");
  if (feed.querySelector("parsererror")) throw new Error("Invalid Atom response");
  return [...feed.getElementsByTagNameNS("*", "entry")].slice(0, 40).map((entry) => {
    const value = (tag: string) => entry.getElementsByTagNameNS("*", tag)[0]?.textContent?.trim() ?? "";
    return {
      title: value("title").replace(/\s+/g, " "),
      authors: [...entry.getElementsByTagNameNS("*", "name")].map((v) => v.textContent).join(" and "),
      year: value("published").slice(0, 4),
      doi: doiOf(value("doi")),
      venue: "arXiv " + value("id").split("/abs/").at(-1),
    };
  });
}

/** Deduplicate by identifier, falling back to title and year only when necessary. */
export function newPapers(items: Citation[], existing: Paper[]) {
  const known = new Set(existing.map((p) => doiOf(p.doi)).filter(Boolean));
  const titles = new Set(existing.map((p) => p.title.toLowerCase().trim() + "/" + p.year));
  return items.filter((p) => {
    const doi = doiOf(p.doi),
      name = p.title.toLowerCase().trim() + "/" + p.year;
    if (!p.title.trim() || (doi ? known.has(doi) : titles.has(name))) return false;
    if (doi) known.add(doi);
    titles.add(name);
    return true;
  });
}
