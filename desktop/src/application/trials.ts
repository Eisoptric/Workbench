import { isRunActive, type ExperimentDraft, type ExperimentRun } from "../domain/research.ts";
import type { ResearchService } from "./research.js";

/** Vary a single literal CLI flag. No shell fragments, ambiguous duplicate options or imported programs. */
export function variants(draft: ExperimentDraft, flag: string, input: string) {
  if (draft.imported || !draft.command || !/^--[a-zA-Z][\w-]*$/.test(flag)) return [];
  if (!/^[\w./:=+ -]+$/.test(draft.command)) return [];
  const parts = draft.command.split(/ +/);
  const found = parts.filter((v) => v === flag || v.startsWith(flag + "="));
  if (found.length !== 1) return [];
  const index = parts.indexOf(found[0]);
  const inline = parts[index] !== flag;
  const baseline = inline ? parts[index].slice(flag.length + 1) : parts[index + 1];
  const valid = (v: string) => /^([a-zA-Z0-9_][\w.-]*|-\d+(\.\d+)?)$/.test(v);
  const values = [...new Set(input.split(",").map((v) => v.trim()))];
  if (!baseline || !valid(baseline) || values.length > 8 || !values.every(valid)) return [];
  return [baseline, ...values.filter((v) => v !== baseline)].map((value) => {
    const args = parts.slice();
    args[inline ? index : index + 1] = inline ? flag + "=" + value : value;
    return { value, command: args.join(" ") };
  });
}

export interface Trial {
  draft: ExperimentDraft;
  flag: string;
  input: string;
  scorer: string;
  higher: boolean;
  remote: boolean;
  seconds: number;
  model: string;
}

/** Branch from an experiment without rewriting its draft. Freeze the entire design before the first measurement. */
export async function conduct(
  service: ResearchService,
  project: string,
  trial: Trial,
  current: () => boolean,
  update: (run: ExperimentRun, value: string) => void,
  wait = () => new Promise<void>((done) => setTimeout(done, 2000)),
) {
  const { draft, flag, input, scorer, remote, seconds, model } = trial;
  const commands = variants(draft, flag, input);
  if (commands.length < 2 || !scorer.trim() || !Number.isInteger(seconds) || seconds < 1 || seconds > 604800)
    throw new Error("Invalid trial design");
  const { kind, inputs, evaluation, models, questionId, hypothesisId, labels, labelAliases, seeds } = draft;
  const versions = [];
  const target = remote ? (await service.remoteTarget(project)).target : null;
  if (remote && !target) throw new Error("No remote host configured");
  for (const item of commands) {
    if (!current()) return;
    const branch = await service.createExperiment(project, {
      title: draft.title + " · " + flag + "=" + item.value,
      command: item.command,
      kind,
      inputs,
      evaluation,
      models,
      questionId,
      hypothesisId,
      labels,
      labelAliases,
      seeds,
      sandbox: { isolated: true, network: false },
    });
    const frozen = await service.freeze(project, branch.id);
    if (frozen.command !== item.command || frozen.archived || frozen.imported) throw new Error("Unexpected frozen command");
    versions.push({ ...item, versionId: frozen.id });
  }
  let baseline = "";
  for (const item of versions) {
    if (!current()) return;
    if (remote && JSON.stringify((await service.remoteTarget(project)).target) !== JSON.stringify(target))
      throw new Error("Remote target changed");
    if (!current()) return;
    const clientId = crypto.randomUUID();
    let run = remote
      ? await service.startRemote(project, { versionId: item.versionId, clientId, timeoutSeconds: seconds })
      : await service.startRun(project, item.versionId, clientId);
    const deadline = Date.now() + seconds * 1000;
    update(run, item.value);
    while (isRunActive(run.status)) {
      if (!current() || Date.now() >= deadline) {
        await service.stopRun(project, run.id);
        throw new Error("Stop requested for " + run.id);
      }
      await wait();
      run = await service.run(project, run.id);
      update(run, item.value);
    }
    if (!current()) return;
    if (run.status !== "completed" || run.sealIntact === false || run.inputsChanged?.length) throw new Error("Check run " + run.id);
    if (!baseline) {
      baseline = run.id;
      continue;
    }
    const request = {
      left: { runId: baseline, modelId: model || undefined },
      right: { runId: run.id, modelId: model || undefined },
      scorer: scorer.trim(),
      higherIsBetter: trial.higher,
      only: "regressed",
    };
    const result = await service.pairedComparison(project, request);
    if (result.comparison.result !== "comparable" || !result.summary.independentSamples)
      throw new Error("No comparable observations for " + run.id);
    if (result.summary.regressed)
      await service.pairedComparison(project, { ...request, save: true, title: flag + "=" + item.value + " · " + scorer });
    const report = { flag, value: item.value, baseline: commands[0].value, scorer, higherIsBetter: trial.higher, ...result.summary };
    await service.addFinding(project, JSON.stringify(report), "observation", [baseline, run.id]);
  }
}
