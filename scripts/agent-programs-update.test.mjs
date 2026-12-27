// The weekly look for new Claude Code and Codex versions: which one it proposes, what it reads from the programs, and what
// its pull request says. The trial itself runs the real programs, in the Agent programs workflow.
import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeTools, codexTools, declaredTools } from "./agent-programs-trial.mjs";
import { compareTools, newest, report, toolsWithRules, withVersions } from "./agent-programs-update.mjs";

const NOW = Date.parse("2026-12-28T00:00:00Z");
/** What npm answers for a package with these versions, by the day each came out. */
const entry = (latest, days, deprecated = []) => ({
  "dist-tags": { latest },
  time: Object.fromEntries(Object.entries(days).map(([version, day]) => [version, `${day}T00:00:00Z`])),
  versions: Object.fromEntries(Object.keys(days).map((version) => [version, deprecated.includes(version) ? { deprecated: "broken" } : {}])),
});

test("the newest finished release that has been public long enough is proposed", () => {
  const days = { "0.9.0": "2026-12-01", "0.10.0": "2026-12-15", "0.10.1": "2026-12-20", "0.11.0-alpha.1": "2026-12-10", "0.12.0": "2026-12-26" };
  assert.equal(newest(entry("0.12.0", days), "0.9.0", 7, NOW), "0.10.1");
  assert.equal(newest(entry("0.12.0", days), "0.9.0", 0, NOW), "0.12.0");
  assert.equal(newest(entry("0.12.0", days, ["0.10.1"]), "0.9.0", 7, NOW), "0.10.0", "a deprecated one is passed over");
  assert.equal(newest(entry("0.10.0", days), "0.9.0", 0, NOW), "0.10.0", "nothing newer than what the publisher calls latest");
  assert.equal(newest(entry("0.12.0", days), "0.12.0", 7, NOW), "0.12.0", "never an older one than is pinned");
});

test("the tools are read from what each program sends its model, without the app's own", () => {
  assert.deepEqual(
    claudeTools({ tools: [{ name: "Bash", input_schema: { properties: { command: {}, timeout: {} } } }, { name: "mcp__workbench__notes" }, { name: "Later", defer_loading: true }] }).map(({ name, inputs }) => [name, inputs]),
    [["Bash", ["command", "timeout"]]],
  );
  const exec = "Runs code.\n\n### `exec_command`\nRuns a command.\n```ts\ndeclare const tools: { exec_command(args: {\n  // The command.\n  cmd: string;\n  tty?: boolean;\n}): Promise<{\n  output: string;\n}>; };\n```\n\n### `mcp__workbench__notes`\nThe app's.\n";
  const request = { input: [{ type: "additional_tools", tools: [
    { type: "namespace", name: "functions", tools: [{ type: "custom", name: "exec", description: exec }] },
    { type: "namespace", name: "clock", tools: [{ type: "function", name: "sleep", parameters: { properties: { duration_ms: {} } } }] },
  ] }] };
  assert.deepEqual(codexTools(request).map(({ name, inputs }) => [name, inputs]), [["clock.sleep", ["duration_ms"]], ["exec", []], ["exec: exec_command", ["cmd", "tty"]]]);
  assert.deepEqual(codexTools({ tools: [{ type: "function", name: "shell", parameters: { properties: { command: {} } } }] }).map((tool) => tool.name), ["shell"]);
  assert.deepEqual(declaredTools("export interface MonitorInput {\n}\nexport type ToolInputSchemas =\nexport interface MonitorOutput {\n}\nexport interface BashInput {}\n"), ["Bash", "Monitor"]);
});

const tool = (name, inputs = [], digest = "same") => ({ name, inputs, digest });

test("tools that are new, gone, or take other inputs are told apart from reworded ones", () => {
  assert.deepEqual(compareTools([tool("Bash", ["command"]), tool("Read"), tool("Old")], [tool("Bash", ["command", "host"], "other"), tool("Read", [], "other"), tool("Monitor")]), {
    added: ["Monitor"],
    removed: ["Old"],
    inputs: [{ name: "Bash", added: ["host"], removed: [] }],
    reworded: ["Bash", "Read"],
  });
  assert.deepEqual([...toolsWithRules('const OFF: &str = "WebSearch,Monitor"; "Bash" => "code"')], ["WebSearch", "Monitor", "Bash"]);
});

const from = { "claude-code": "0.3.1", codex: "0.1.0", uv: "1.0.0" };
const to = { ...from, "claude-code": "0.3.2" };
const tried = (version, tools, more = {}) => ({ version, reported: "x", checks: [{ name: "Runs", ok: true }], tools, declared: ["Bash"], ...more });

test("the pull request puts new tools first, and stays a draft when the trial fails", () => {
  const trial = (after) => ({ from: { "claude-code": tried("0.3.1", [tool("Bash")]) }, to: { "claude-code": after } });
  const calm = report(from, to, trial(tried("0.3.2", [tool("Bash")])));
  assert.deepEqual([calm.title, calm.draft], ["Programs: Claude Code 0.3.1 → 0.3.2", false]);
  assert.match(calm.body, /No new tools or inputs were seen/);
  assert.doesNotMatch(calm.body, /### Codex/, "a program that stays is not reported");

  const added = report(from, to, trial(tried("0.3.2", [tool("Bash"), tool("Monitor")])));
  assert.match(added.body, /There are new tools or inputs to look at first/);
  assert.match(added.body, /\*\*New tools: `Monitor`\*\*/);
  assert.match(added.body, /no rule for, new or not: `Bash`, `Monitor`/);

  const declared = report(from, to, trial(tried("0.3.2", [tool("Bash")], { declared: ["Bash", "Artifact"] })));
  assert.match(declared.body, /look at first/);
  assert.match(declared.body, /own list of tool inputs: `Artifact`/);

  const failed = report(from, to, trial(tried("0.3.2", [], { checks: [{ name: "Runs", ok: false, detail: "gone @someone <b>" }] })));
  assert.equal(failed.draft, true);
  assert.match(failed.body, /did not pass the trial/);
  assert.match(failed.body, /tools could not be compared/, "an empty list is not taken for no new tools");
  assert.doesNotMatch(failed.body, /@someone|<b>/, "what a program says stays plain text");

  const unread = report(from, to, trial(tried("0.3.2", [tool("Bash")], { declared: [] })));
  assert.match(unread.body, /could not be read/);

  const unfinished = report(from, to, null);
  assert.equal(unfinished.draft, true);
  assert.match(unfinished.body, /did not finish/);
});

test("the CHANGELOG names the versions once under Unreleased, and keeps what an entry there already says", () => {
  const released = "# Changelog\n\nIntro.\n\n## 0.8.0 (2026-12-26)\n\n### Changed\n\n- **Codex 0.1.0.** Old.\n";
  const moved = { codex: "0.2.0", claude: "2.1.2", sdk: "0.3.2" };
  const line = "- **Codex 0.2.0 and Claude Code 2.1.2 (Agent SDK 0.3.2).** Download them in Settings → General.";
  const first = withVersions(released, moved);
  assert.equal(first, released.replace("## 0.8.0", `## Unreleased\n\n### Changed\n\n${line}\n\n## 0.8.0`));
  assert.equal(withVersions(first, { codex: "0.3.0" }), first.replace("Codex 0.2.0", "Codex 0.3.0"), "the other program stays named");

  const said = released.replace("## 0.8.0", "## Unreleased\n\n### Changed\n\n- Other.\n- **Claude Code 2.1.1 (Agent SDK 0.3.1).** Its `Monitor` is off.\n\n## 0.8.0");
  assert.equal(withVersions(said, moved), said.replace("Claude Code 2.1.1 (Agent SDK 0.3.1)", "Codex 0.2.0 and Claude Code 2.1.2 (Agent SDK 0.3.2)"));

  const fixes = released.replace("## 0.8.0", "## Unreleased\n\n### Fixed\n\n- A fix.\n\n## 0.8.0");
  assert.equal(withVersions(fixes, moved), fixes.replace("- A fix.\n", `- A fix.\n\n### Changed\n\n${line}\n`));
  const changes = released.replace("## 0.8.0", "## Unreleased\n\n### Changed\n\n- Other.\n\n## 0.8.0");
  assert.equal(withVersions(changes, moved), changes.replace("- Other.", `${line}\n- Other.`));
});
