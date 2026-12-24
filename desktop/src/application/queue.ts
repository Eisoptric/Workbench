import { isRunActive, type ExperimentRun, type FrozenVersion } from "../domain/research.ts";
import type { ResearchService } from "./research.js";
import { t } from "../domain/i18n.ts";

export type Allocation = { partition: string; cpus: number; gpus: number; memoryGiB: number };
export type QueuePlan = {
  version: FrozenVersion;
  mode: "local" | "ssh" | "slurm";
  minutes: number;
  seeds: string;
  allocation: Allocation;
  rate: number;
  retry: boolean;
};

/** Preview also validates the request. Blank seeds run the exact version once. */
export function queuePreview(plan: QueuePlan) {
  const { version, minutes, allocation: a, rate } = plan;
  if (
    !version.command ||
    version.imported ||
    version.archived ||
    !Number.isSafeInteger(minutes) ||
    minutes < 1 ||
    minutes > 10080 ||
    !Number.isFinite(rate) ||
    rate < 0
  )
    throw Error(t("Invalid job budget"));
  if (
    plan.mode === "slurm" &&
    (!/^[\w.-]{0,64}$/.test(a.partition) ||
      ![a.cpus, a.gpus, a.memoryGiB].every(Number.isSafeInteger) ||
      a.cpus < 1 ||
      a.cpus > 256 ||
      a.gpus < 0 ||
      a.gpus > 16 ||
      a.memoryGiB < 1 ||
      a.memoryGiB > 4096)
  )
    throw Error(t("Invalid Slurm allocation"));
  const values = plan.seeds.trim() ? plan.seeds.split(",").map((s) => s.trim()) : [];
  if (
    values.length > 32 ||
    values.some((v) => !/^\d{1,10}$/.test(v) || Number(v) > 4294967295) ||
    new Set(values.map(Number)).size !== values.length
  )
    throw Error(t("Use up to 32 distinct integer seeds"));
  const hours = (((values.length || 1) * minutes) / 60) * (plan.retry ? 2 : 1);
  return { seeds: values.map(Number), hours, cost: hours * rate, gpuHours: plan.mode === "slurm" ? hours * a.gpus : 0 };
}

/** Freeze every seed before the first launch. Never retry ambiguous failures or contact a changed host. */
export async function runQueue(
  service: ResearchService,
  project: string,
  plan: QueuePlan,
  live: () => boolean,
  progress: (run: ExperimentRun) => void,
  wait = () => new Promise<void>((resolve) => setTimeout(resolve, 1500)),
) {
  const { seeds } = queuePreview(plan),
    v = plan.version;
  const versions: FrozenVersion[] = [];
  const remote = plan.mode !== "local";
  const host = remote ? (await service.remoteTarget(project)).target : null;
  if (remote && !host) throw Error(t("No remote host configured"));
  for (const seed of seeds) {
    if (!live()) return;
    const draft = await service.createExperiment(project, {
      title: v.id + " · seed " + seed,
      kind: v.kind,
      command: v.command,
      cwd: v.cwd,
      inputs: v.declaredInputs,
      questionId: v.questionId,
      hypothesisId: v.hypothesisId,
      evaluation: v.evaluation ?? undefined,
      seeds: [seed, ...(v.seeds ?? []).slice(1)],
      models: v.models?.map(({ modelId, role }) => ({ modelId, role })),
      sandbox: { isolated: true, network: false },
      parentVersionId: v.id,
    });
    const frozen = await service.freeze(project, draft.id);
    if (
      frozen.command !== v.command ||
      frozen.archived ||
      frozen.seeds?.[0] !== seed ||
      JSON.stringify(frozen.inputs) !== JSON.stringify(v.inputs)
    )
      throw Error(t("Inputs changed. Review the new version."));
    versions.push(frozen);
  }
  if (!seeds.length) versions.push(v);
  for (const version of versions) {
    for (let attempt = 0; attempt <= (plan.retry ? 1 : 0); attempt++) {
      if (!live()) return;
      if (remote && JSON.stringify((await service.remoteTarget(project)).target) !== JSON.stringify(host))
        throw Error(t("Remote target changed"));
      if (!live()) return;
      const clientId = crypto.randomUUID();
      let run = remote
        ? await service.startRemote(project, {
            versionId: version.id,
            clientId,
            timeoutSeconds: plan.minutes * 60,
            slurm: plan.mode === "slurm" ? plan.allocation : undefined,
          })
        : await service.startRun(project, version.id, clientId);
      const deadline = Date.now() + plan.minutes * 60000;
      while (isRunActive(run.status)) {
        progress(run);
        if (!live() || Date.now() >= deadline) {
          await service.stopRun(project, run.id);
          throw Error(t("Stop requested") + " · " + run.id);
        }
        await wait();
        run = await service.run(project, run.id);
      }
      progress(run);
      if (run.status === "completed" && run.sealIntact !== false && !run.inputsChanged?.length) break;
      if (run.status !== "failed" || !plan.retry || attempt || run.samples) throw Error(t("Check execution and seal") + " · " + run.id);
    }
  }
}
