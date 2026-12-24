import { useEffect, useState, type ReactNode } from "react";
import { coalesce } from "../../application/refresh.js";
import { desktop } from "../../application/desktop.js";
import { t } from "../../domain/i18n.js";
import { bytesText, durationText, isRunActive, throughput, type ExperimentRun, type ResourcePoint, type RunResources } from "../../domain/research.js";
import { Notice } from "../ui/base/Notice.js";
import { messageOf } from "../ui/Parts.js";

const service = desktop.research;

/** What a run costs: processor, memory, GPUs and how fast its samples come, read again every two seconds while it lives. */
export function Resources(props: { projectId: string; run: ExperimentRun; notify: (message: string) => void }) {
  const { projectId, run, notify } = props;
  const [read, setRead] = useState<RunResources | null>(null);
  const active = isRunActive(run.status);

  useEffect(() => {
    let live = true;
    const load = coalesce(() =>
      service
        .resources(projectId, run.id)
        .then((latest) => {
          if (live) setRead(latest);
        })
        .catch((error: unknown) => {
          if (live) notify(messageOf(error));
        }));
    void load();
    const timer = active ? window.setInterval(() => void load(), 2000) : null;
    return () => {
      live = false;
      if (timer !== null) window.clearInterval(timer);
    };
  }, [active, notify, projectId, run.id]);

  const points = read?.points ?? [];
  const last = points.at(-1);
  if (!read) return <p className="text-xs text-muted-foreground">{t("Reading…")}</p>;
  if (!last) return <p className="text-xs text-muted-foreground">{active ? t("The first reading comes within two seconds.") : t("Nothing was sampled for this run.")}</p>;
  const rate = throughput(points);
  const tokenRate = throughput(points, 10, (point) => point.outputTokens);
  const peakMemory = Math.max(...points.map((point) => point.memoryBytes ?? 0));
  const peakDevice = Math.max(...points.map((point) => point.deviceMemoryBytes ?? 0));
  const gpu = last.gpus?.[0];

  return (
    <div className="flex flex-col gap-4">
      {last.samplesRewrites ? <Notice tone="wait">{last.samplesRewrites === 1 ? t("samples.jsonl was rewritten 1 time. Counts restarted from the current file. A run must append samples; earlier file contents may have been lost.") : t("samples.jsonl was rewritten {count} times. Counts restarted from the current file. A run must append samples; earlier file contents may have been lost.", { count: last.samplesRewrites })}</Notice> : null}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-x-8 gap-y-5">
        <Metric label={active ? t("Running for") : t("Ran for")} value={durationText(last.elapsedMs)} hint={read.system.host ? t("Measured on {host}, where the run ran.", { host: read.system.host }) : undefined} />
        <Metric
          label={t("Processor")}
          value={last.cpuPercent === null ? "—" : `${last.cpuPercent.toFixed(0)}%`}
          hint={last.processes === 1 ? t("of {total}% on {cpus} cores, 1 process", { total: read.system.cpus * 100, cpus: read.system.cpus }) : t("of {total}% on {cpus} cores, {processes} processes", { total: read.system.cpus * 100, cpus: read.system.cpus, processes: last.processes ?? 0 })}
          line={<Sparkline label={t("Processor %")} points={points} pick={(point) => point.cpuPercent} />}
        />
        <Metric
          label={t("Memory use")}
          value={bytesText(last.memoryBytes)}
          hint={t("peak {value}", { value: bytesText(peakMemory) })}
          line={<Sparkline label={t("Memory use")} points={points} pick={(point) => point.memoryBytes} format={bytesText} />}
        />
        <Metric
          label={t("Samples")}
          value={last.samplesLines.toLocaleString()}
          hint={rate === null ? bytesText(last.samplesBytes) : t("{rate} per second, {size}", { rate: rate.toFixed(rate < 1 ? 2 : 1), size: bytesText(last.samplesBytes) })}
          line={<Sparkline label={t("Samples")} points={points} pick={(point) => point.samplesLines} />}
        />
        {last.inputTokens || last.outputTokens ? (
          <Metric
            label={t("Tokens")}
            value={t("{count} out", { count: last.outputTokens.toLocaleString() })}
            hint={
              tokenRate === null
                ? t("{input} in, as the program reported", { input: last.inputTokens.toLocaleString() })
                : t("{input} in, {rate} out per second, as the program reported", { input: last.inputTokens.toLocaleString(), rate: tokenRate.toFixed(tokenRate < 10 ? 1 : 0) })
            }
            line={last.outputTokens ? <Sparkline label={t("Output tokens")} points={points} pick={(point) => point.outputTokens} /> : undefined}
          />
        ) : null}
        {last.deviceMemoryBytes !== null ? (
          <Metric
            label={t("Device memory")}
            value={bytesText(last.deviceMemoryBytes)}
            hint={t("peak {value}, as the program reported", { value: bytesText(peakDevice) })}
            line={<Sparkline label={t("Device memory")} points={points} pick={(point) => point.deviceMemoryBytes} format={bytesText} />}
          />
        ) : null}
        {gpu ? (
          <Metric
            label={gpu.name}
            value={gpu.utilizationPercent === null ? "—" : `${gpu.utilizationPercent.toFixed(0)}%`}
            hint={t("{used} of {total}", { used: bytesText(gpu.memoryUsedBytes), total: bytesText(gpu.memoryTotalBytes) })}
            line={<Sparkline label="GPU %" points={points} pick={(point) => point.gpus?.[0]?.utilizationPercent ?? null} />}
          />
        ) : (
          <Metric label="GPU" value={t("None seen")} hint={read.system.platform === "macos" ? t("Apple GPUs are not reported by the system") : read.system.host ? t("nvidia-smi is not on that host") : t("nvidia-smi is not on this computer")} />
        )}
      </div>
      <p className="max-w-[46rem] text-xs text-muted-foreground">{t("Sampled every two seconds from the run's own processes. Nothing here is derived; a number the system did not give is left out.")}</p>
    </div>
  );
}

/** One thing a run costs: what it is, how much of it now, how it went, and what to read it against. */
function Metric(props: { label: string; value: string; hint?: string; line?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col text-xs">
      <span className="truncate text-muted-foreground" title={props.label}>{props.label}</span>
      <strong className="text-base">{props.value}</strong>
      {props.line}
      {props.hint ? <span className="text-pretty text-muted-foreground">{props.hint}</span> : null}
    </div>
  );
}

/** One line over time, from nothing to its own top value; the title carries the numbers. */
function Sparkline(props: { label: string; points: ResourcePoint[]; pick: (point: ResourcePoint) => number | null; format?: (value: number) => string }) {
  const { label, points, pick, format = (value: number) => value.toFixed(value < 10 ? 1 : 0) } = props;
  const read = points.map((point) => pick(point) ?? 0);
  // One reading is a level, not a fall from it to nothing.
  const values = read.length === 1 ? [read[0], read[0]] : read;
  const top = Math.max(...values, Number.EPSILON);
  const width = 240;
  const height = 32;
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const line = values.map((value, index) => `${(index * step).toFixed(1)},${(height - (value / top) * (height - 4) - 2).toFixed(1)}`).join(" ");
  const latest = values.at(-1) ?? 0;
  return (
    <figure className="mx-0 my-1.5 text-primary" title={t("{label}: now {now}, top {top}", { label, now: format(latest), top: format(top) })}>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="block h-8 w-full" role="img" aria-label={t("{label} over time, now {now}", { label, now: format(latest) })}>
        <polygon points={`0,${height} ${line} ${width},${height}`} fill="currentColor" opacity="0.1" />
        <polyline points={line} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </figure>
  );
}
