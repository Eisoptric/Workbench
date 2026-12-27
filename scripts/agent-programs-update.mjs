// Finds newer Claude Code and Codex versions for the app to pin, and writes the pull request that proposes them. The
// "Agent programs" workflow runs it every week; scripts/agent-programs-trial.mjs tries the versions in between.
//
//   node scripts/agent-programs-update.mjs find [--days 7]           prints update=true|false and the versions to move to
//   node scripts/agent-programs-update.mjs changelog <earlier>       names in CHANGELOG.md what moved since that manifest
//   node scripts/agent-programs-update.mjs report <earlier> <trial.json> <out>   writes the pull request's text
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compare, parse } from "./release-version.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST = path.join(root, "crates/workbench-core/src/agent-programs.json");
const REGISTRY = "https://registry.npmjs.org";
const PACKAGES = { "claude-code": "@anthropic-ai/claude-agent-sdk", codex: "@openai/codex" };
const LABELS = { "claude-code": "Claude Code", codex: "Codex" };
const DAY = 24 * 60 * 60 * 1000;

/** Reads `path` from the npm registry, whole. A connection that stalls or fails is tried again a few times. */
export async function fromRegistry(path) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(`${REGISTRY}/${path}`, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`the npm registry answered ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt === 4) throw new Error(`${path}: ${error.message}`);
    }
  }
}

/** What npm publishes about a package: its versions, when each came out, and its tags. */
const registryEntry = async (name) => JSON.parse(await fromRegistry(name.replaceAll("/", "%2f")));

/**
 * The version to move to from `pinned`: the newest finished release that has been public for `days`, so one that is pulled
 * within days is never proposed, and that is no newer than the publisher's own `latest`. `pinned` when there is none.
 */
export function newest(entry, pinned, days, now = Date.now()) {
  const latest = entry["dist-tags"].latest;
  return Object.entries(entry.versions)
    .filter(([version, item]) => parse(version) && !parse(version).suffix && !item.deprecated)
    .map(([version]) => version)
    .filter((version) => compare(version, latest) <= 0 && now - Date.parse(entry.time[version]) >= days * DAY)
    .filter((version) => compare(version, pinned) > 0)
    .sort(compare)
    .at(-1) ?? pinned;
}

/** The version of each program a manifest pins. */
export function pinnedVersions(manifest) {
  return Object.fromEntries(Object.entries(manifest).map(([program, platforms]) => [program, Object.values(platforms)[0].version]));
}

/** How the CHANGELOG names these versions: `Codex 0.180.0 and Claude Code 2.1.358 (Agent SDK 0.3.358)`. */
function named({ codex, claude, sdk }) {
  return [codex && `Codex ${codex}`, claude && `Claude Code ${claude} (Agent SDK ${sdk})`].filter(Boolean).join(" and ");
}

/**
 * The CHANGELOG with the versions moved to under Unreleased. An entry there that already names versions of the programs,
 * from an update that is not released yet, is brought up to date and keeps what else it says.
 */
export function withVersions(changelog, moved) {
  const start = changelog.search(/^## /m);
  if (start < 0) throw new Error("CHANGELOG.md has no version heading");
  if (!/^## unreleased\b/i.test(changelog.slice(start))) {
    return `${changelog.slice(0, start)}## Unreleased\n\n### Changed\n\n${entryFor(moved)}\n\n${changelog.slice(start)}`;
  }
  const next = changelog.slice(start + 3).search(/^## /m);
  const end = next < 0 ? changelog.length : start + 3 + next;
  const section = changelog.slice(start, end);
  const known = /^- \*\*(?:Codex (?<codex>[\d.]+\d))?(?: and )?(?:Claude Code (?<claude>[\d.]+\d) \(Agent SDK (?<sdk>[\d.]+\d)\))?\.\*\*/m;
  let written;
  if (known.test(section)) {
    written = section.replace(known, (...found) => `- **${named({ ...found.at(-1), ...moved })}.**`);
  } else if (/^### Changed\n/m.test(section)) {
    written = section.replace(/^### Changed\n+/m, (heading) => `${heading}${entryFor(moved)}\n`);
  } else {
    written = `${section.trimEnd()}\n\n### Changed\n\n${entryFor(moved)}\n${next < 0 ? "" : "\n"}`;
  }
  return changelog.slice(0, start) + written + changelog.slice(end);
}

/** A new CHANGELOG entry for the versions moved to. */
function entryFor(moved) {
  return `- **${named(moved)}.** Download ${moved.codex && moved.claude ? "them" : "it"} in Settings → General.`;
}

/** Text from a program as inline code: names only, so nothing a program says can become a link, a mention or markup. */
const code = (name) => `\`${String(name).replaceAll(/[^\w.:/ ()-]/g, "?").slice(0, 120)}\``;
const list = (names) => names.map(code).join(", ");

/** How the tools two versions of a program offer differ. */
export function compareTools(before, after) {
  const old = new Map(before.map((tool) => [tool.name, tool]));
  const now = new Map(after.map((tool) => [tool.name, tool]));
  const kept = after.filter((tool) => old.has(tool.name));
  return {
    added: after.filter((tool) => !old.has(tool.name)).map((tool) => tool.name),
    removed: before.filter((tool) => !now.has(tool.name)).map((tool) => tool.name),
    inputs: kept
      .map((tool) => ({
        name: tool.name,
        added: tool.inputs.filter((input) => !old.get(tool.name).inputs.includes(input)),
        removed: old.get(tool.name).inputs.filter((input) => !tool.inputs.includes(input)),
      }))
      .filter((tool) => tool.added.length > 0 || tool.removed.length > 0),
    reworded: kept.filter((tool) => old.get(tool.name).digest !== tool.digest).map((tool) => tool.name),
  };
}

/** The names of Claude Code's tools that the app's own code mentions: it allows, asks about, rules on or turns off each of them. */
export function toolsWithRules(source) {
  return new Set([...source.matchAll(/"([A-Z][A-Za-z,]+)"/g)].flatMap((match) => match[1].split(",")));
}

/** What the trial says about one program, for the pull request. `ok` is whether every check of the new version passed. */
function programReport(program, before, after, ruled) {
  const lines = [`### ${LABELS[program]} ${before.version} → ${after.version}`, ""];
  if (after.reported) lines.push(`The program calls itself ${code(after.reported)}.`, "");
  const ok = after.checks.length > 0 && after.checks.every((check) => check.ok);
  lines.push("| Tried with the real program | Now | New |", "| --- | --- | --- |");
  const mark = (check) => (check ? (check.ok ? "passed" : "**failed**") : "not run");
  for (const check of after.checks) lines.push(`| ${check.name} | ${mark(before.checks.find((item) => item.name === check.name))} | ${mark(check)} |`);
  lines.push("");
  for (const check of after.checks.filter((item) => !item.ok)) lines.push(`- ${check.name}: ${code(check.detail ?? "no reason given")}`);
  if (!ok) lines.push("");

  // Without both lists there is nothing to compare, which must not read as "no new tools".
  const comparable = before.tools.length > 0 && after.tools.length > 0;
  const tools = comparable ? compareTools(before.tools, after.tools) : null;
  // Codex publishes no such list. One of Claude Code's that could not be read is said, not taken for an empty one.
  const unread = program === "claude-code" && !(before.declared?.length > 0 && after.declared?.length > 0);
  const declared = unread ? [] : (after.declared ?? []).filter((name) => !before.declared.includes(name));
  if (!tools) lines.push("**The tools could not be compared.** Compare them by hand before merging.");
  else {
    lines.push(tools.added.length > 0 ? `- **New tools: ${list(tools.added)}**` : "- New tools: none seen");
    if (tools.removed.length > 0) lines.push(`- Tools gone: ${list(tools.removed)}`);
    for (const tool of tools.inputs) {
      const changed = [tool.added.length > 0 && `new ${list(tool.added)}`, tool.removed.length > 0 && `gone ${list(tool.removed)}`].filter(Boolean);
      lines.push(`- Inputs of ${code(tool.name)}: ${changed.join("; ")}`);
    }
    const reworded = tools.reworded.filter((name) => !tools.inputs.some((tool) => tool.name === name));
    const unruled = program === "claude-code" ? after.tools.map((tool) => tool.name).filter((name) => !ruled.has(name)) : [];
    if (unruled.length > 0) lines.push(`- All tools offered that the app has no rule for, new or not: ${list(unruled)}`);
    if (reworded.length > 0) lines.push(`- Described differently, same inputs: ${list(reworded)}`);
  }
  if (declared.length > 0) lines.push(`- **New in the Agent SDK's own list of tool inputs: ${list(declared)}.** A tool can be there and not in the trial, such as one only for signed-in accounts.`);
  if (unread) lines.push("- **The Agent SDK's own list of tool inputs could not be read.** Compare `sdk-tools.d.ts` of both versions by hand.");
  lines.push("");
  return { text: lines.join("\n"), ok, look: !tools || unread || tools.added.length > 0 || tools.inputs.some((tool) => tool.added.length > 0) || declared.length > 0 };
}

/** The pull request: its title, its text, and whether it needs work before it can be merged. `trial` is null when it did not finish. */
export function report(from, to, trial, ruled = new Set()) {
  const moved = Object.keys(PACKAGES).filter((program) => from[program] !== to[program]);
  const title = `Programs: ${moved.map((program) => `${LABELS[program]} ${from[program]} → ${to[program]}`).join(", ")}`;
  const parts = trial ? moved.map((program) => programReport(program, trial.from[program], trial.to[program], ruled)) : [];
  const ok = parts.length > 0 && parts.every((part) => part.ok);
  const look = parts.some((part) => part.look);
  const verdict = !trial
    ? "**The trial of the new versions did not finish, so nothing below was tested.** See the workflow run."
    : [
        ok ? "The new versions passed the trial." : "**The new versions did not pass the trial.** This stays a draft until that is understood.",
        look
          ? "**There are new tools or inputs to look at first.** In Auto, the app lets a Claude Code tool it does not know run without asking. One that runs commands, reaches the network or publishes something belongs in `DISALLOWED_TOOLS` in `crates/workbench-core/src/claude_code.rs`, or in its rules, before this is merged."
          : "No new tools or inputs were seen.",
      ].join("\n\n");
  const body = [
    "Opened by the weekly Agent programs workflow. Merging it changes what the next release downloads; it releases nothing.",
    verdict,
    ...parts.map((part) => part.text.trimEnd()),
    "## Not covered",
    "- The trial signs in to no account and asks no real model: the programs talk to a stand-in API on Linux. Tools that depend on an account, and macOS and Windows, were not tried.\n- The `check` job runs the contract tests against stand-ins of the programs, not the programs.",
    "Release notes: [Claude Code](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md), [Codex](https://github.com/openai/codex/releases).",
  ].join("\n\n");
  return { title, body: `${body}\n`, draft: !ok };
}

const readManifest = (file) => JSON.parse(readFileSync(file, "utf8"));

/** Prints `key=value` lines, for people and for the workflow's later steps. */
function answer(values) {
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n") + "\n";
  process.stdout.write(lines);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  const pinned = pinnedVersions(readManifest(MANIFEST));
  if (command === "find") {
    const days = args[0] === "--days" ? Number(args[1]) : 7;
    if (!Number.isFinite(days) || days < 0) throw new Error("--days takes a number of days");
    const [claude, codex] = await Promise.all(Object.entries(PACKAGES).map(async ([program, name]) => newest(await registryEntry(name), pinned[program], days)));
    answer({ update: claude !== pinned["claude-code"] || codex !== pinned.codex, claude, codex, uv: pinned.uv });
  } else if (command === "changelog") {
    const before = pinnedVersions(readManifest(args[0]));
    const sdk = pinned["claude-code"];
    const moved = {
      ...(before.codex === pinned.codex ? {} : { codex: pinned.codex }),
      ...(before["claude-code"] === sdk ? {} : { claude: (await registryEntry(PACKAGES["claude-code"])).versions[sdk].claudeCodeVersion, sdk }),
    };
    const file = path.join(root, "CHANGELOG.md");
    if (Object.keys(moved).length > 0) writeFileSync(file, withVersions(readFileSync(file, "utf8"), moved));
  } else if (command === "report") {
    const [before, trialFile, out] = args;
    if (!out) throw new Error("Usage: node scripts/agent-programs-update.mjs report <earlier agent-programs.json> <trial.json> <out>");
    let trial = null;
    try {
      trial = JSON.parse(readFileSync(trialFile, "utf8"));
    } catch {
      // The trial did not get as far as writing its results; the pull request says so.
    }
    const { title, body, draft } = report(pinnedVersions(readManifest(before)), pinned, trial, toolsWithRules(readFileSync(path.join(root, "crates/workbench-core/src/claude_code.rs"), "utf8")));
    writeFileSync(out, body);
    answer({ title, draft });
  } else throw new Error("Usage: node scripts/agent-programs-update.mjs find|changelog|report");
}
