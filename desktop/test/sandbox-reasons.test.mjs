// The runtime's reasons the sandbox is off are shown in the interface's language, and each one the interface knows is
// one the runtime really gives, word for word.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sandboxReason } from "../src/domain/sandbox.ts";

// The sandbox is a crate from crates.io: cargo knows where it keeps the source of the version in the lock file.
const root = fileURLToPath(new URL("../../", import.meta.url));
const { packages } = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--locked"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] }));
const sandbox = new URL("src/", pathToFileURL(packages.find((item) => item.name === "workbench-sandbox").manifest_path));
const core = new URL("../../crates/workbench-core/src/", import.meta.url);
const runtime = ["sandbox.rs", "appcontainer.rs"].map((name) => readFileSync(new URL(name, sandbox), "utf8")).join("\n") + readFileSync(new URL("admin.rs", core), "utf8");
const known = [...readFileSync(new URL("../src/domain/sandbox.ts", import.meta.url), "utf8").matchAll(/case "(.+)":/g)].map((match) => match[1]);

test("every reason the interface translates is given by the runtime word for word", () => {
  assert.ok(known.length >= 7);
  for (const reason of known) assert.ok(runtime.includes(reason), `the runtime no longer says: ${reason}`);
});

test("a known reason is translated and any other is shown as the runtime said it", () => {
  const marked = (text) => `[${text}]`;
  assert.equal(sandboxReason("the administrator prompt was declined", marked), "[the administrator prompt was declined]");
  assert.equal(sandboxReason("PowerShell could not be started: denied", marked), "PowerShell could not be started: denied");
  assert.equal(sandboxReason(null, marked), "");
});
