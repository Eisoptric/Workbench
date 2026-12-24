import type { FrozenVersion, RemoteTarget } from "../domain/research.ts";
import { t } from "../domain/i18n.ts";

/** What each Slurm job is given. */
export type Allocation = { partition: string; cpus: number; gpus: number; memoryGiB: number };

/** What the person filled in for a batch of runs. */
export type QueuePlan = {
  version: FrozenVersion;
  mode: "local" | "ssh" | "slurm";
  minutes: number;
  seeds: string;
  /** How many go at once. */
  parallel: number;
  /** The GPUs of this computer they take turns on, separated by commas; none leaves the choice to the program. */
  devices: string;
  allocation: Allocation;
  rate: number;
  retry: boolean;
  keepGoing: boolean;
};

/** A batch as the runtime is asked for it. `target` is the host the person looked at, which has to be the one still set. */
export interface QueueRequest {
  version: string;
  place: QueuePlan["mode"];
  seeds?: number[];
  minutes: number;
  parallel: number;
  devices?: string[];
  retry: boolean;
  keepGoing: boolean;
  target?: RemoteTarget;
  slurm?: Allocation;
}

/** The most seeds of one batch, and the most jobs that go at once. */
const MOST_SEEDS = 64;
const MOST_AT_ONCE = 16;

/** A list typed with commas between its items. */
const listed = (text: string) => text.split(",").map((item) => item.trim()).filter(Boolean);

/** What a plan comes to, or an error saying what is wrong with it. Blank seeds run the exact version once. */
export function queuePreview(plan: QueuePlan) {
  const { version, minutes, allocation: a, rate, parallel } = plan;
  if (!version.command || version.imported || version.archived || !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 10080 || !Number.isFinite(rate) || rate < 0) throw Error(t("Invalid job budget"));
  if (
    plan.mode === "slurm" &&
    (!/^[\w.-]{0,64}$/.test(a.partition) || ![a.cpus, a.gpus, a.memoryGiB].every(Number.isSafeInteger) || a.cpus < 1 || a.cpus > 256 || a.gpus < 0 || a.gpus > 16 || a.memoryGiB < 1 || a.memoryGiB > 4096)
  )
    throw Error(t("Invalid Slurm allocation"));
  const seeds = listed(plan.seeds);
  if (seeds.length > MOST_SEEDS || seeds.some((seed) => !/^\d{1,10}$/.test(seed) || Number(seed) > 4294967295) || new Set(seeds.map(Number)).size !== seeds.length)
    throw Error(t("Use up to {count} distinct whole numbers as seeds", { count: MOST_SEEDS }));
  // The field is there only for several jobs at once, and what it held before is not what the person sees now.
  const devices = plan.mode === "local" && parallel > 1 ? listed(plan.devices) : [];
  if (!Number.isSafeInteger(parallel) || parallel < 1 || parallel > MOST_AT_ONCE) throw Error(t("From 1 to {count} jobs can go at once", { count: MOST_AT_ONCE }));
  if (devices.length && devices.length < parallel) throw Error(t("Name a GPU for each job that goes at once"));
  const jobs = seeds.length || 1;
  const hours = ((jobs * minutes) / 60) * (plan.retry ? 2 : 1);
  return {
    seeds: seeds.map(Number),
    devices,
    /** Machine time in all, at most, and how long it can take from start to end. */
    hours,
    longest: ((Math.ceil(jobs / parallel) * minutes) / 60) * (plan.retry ? 2 : 1),
    cost: hours * rate,
    gpuHours: plan.mode === "slurm" ? hours * a.gpus : 0,
  };
}

/** The request for a plan the person has looked through. */
export function queueRequest(plan: QueuePlan, target: RemoteTarget | null): QueueRequest {
  const { seeds, devices } = queuePreview(plan);
  return {
    version: plan.version.id,
    place: plan.mode,
    ...(seeds.length ? { seeds } : {}),
    minutes: plan.minutes,
    parallel: plan.parallel,
    ...(devices.length ? { devices } : {}),
    retry: plan.retry,
    keepGoing: plan.keepGoing,
    ...(plan.mode !== "local" && target ? { target } : {}),
    ...(plan.mode === "slurm" ? { slurm: plan.allocation } : {}),
  };
}
