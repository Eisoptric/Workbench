import { useStudy } from "../shell/StudyContext.js";
import { askAssistant } from "../../application/assistant-requests.js";
import { useEffect, useRef, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { chartOf, figureResult, printPdf, printPng, type Chart } from "../../domain/figure.js";
import type { SampleLine } from "../../domain/research.js";
import { runHasResults } from "../../domain/research.js";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { Card } from "../ui/base/Card.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { useAction, type StudioProps } from "./shared.js";

const service = desktop.research;

/** Rasterize only the chart rendered by this component. Its labels are text nodes. */
async function download(svg: SVGSVGElement, chart: Chart, format: "png" | "pdf") {
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = chart.wide ? 4200 : 2100;
    canvas.height = Math.round((canvas.width * 360) / 640);
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    const raw = atob(canvas.toDataURL(format === "png" ? "image/png" : "image/jpeg", 0.99).split(",")[1]);
    const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    const output = format === "png" ? printPng(bytes) : printPdf(bytes, canvas.width, canvas.height);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([new Uint8Array(output)], { type: format === "png" ? "image/png" : "application/pdf" }));
    link.download = chart.runId + "." + format;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A frozen run, point annotations and a versioned recipe. No interpolation between unrelated experiments. */
export function Figures(props: StudioProps) {
  const { inspect } = useStudy();
  const [wideView, focus] = useState(false);
  const runs = props.records.runs.filter((run) => runHasResults(run.status) && run.sealIntact !== false);
  const [chart, set] = useState<Chart>({
    title: "",
    metric: "",
    runId: "",
    versionId: "",
    color: "#23407a",
    dashed: false,
    interval: true,
    raw: true,
    wide: false,
    point: 0,
    annotation: "",
  });
  const [history, setHistory] = useState("");
  const [data, setData] = useState<{ id: string; items: SampleLine[] }>();
  const [instruction, setInstruction] = useState("");
  const run = runs.find((r) => r.id === chart.runId) ?? (!chart.runId ? runs.at(-1) : undefined);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const { busy, act, notice } = useAction(props.notify);
  const project = props.project.id;
  useEffect(() => {
    let live = true;
    if (run)
      void service
        .allSamples(project, run.id, 5001)
        .then((items) => {
          if (live) setData({ id: run.id, items });
        })
        .catch((e) => {
          if (live) props.notify(String(e));
        });
    return () => {
      live = false;
    };
  }, [project, run?.id]);
  const rows = data && data.id === run?.id ? data.items : [];
  const names = [...new Set(rows.flatMap((row) => Object.keys(row.scores ?? {}).filter((k) => typeof row.scores?.[k] === "number")))];
  const version = props.records.versions.find((v) => v.id === run?.versionId);
  const primary = version?.evaluation?.analysis?.score ?? run?.analysisCheck?.spec?.score;
  const metric = chart.metric || (primary && names.includes(primary) ? primary : names[0]) || "";
  const { points, caption, method, claimMismatch } = figureResult(rows, metric, run, primary);
  const values = points.flatMap((p) => [...(chart.raw ? p.values : []), p.mean, ...(chart.interval && p.ci ? p.ci : [])]);
  const low = Math.min(...values, 0);
  const high = Math.max(...values, 0);
  const y = (v: number) => 283 - (207 * (v - low)) / (high - low || 1);
  const x = (i: number) => 76 + (544 * (i + 0.5)) / points.length;
  const versions = props.records.entries.filter((e) => e.kind === "figure");
  const change = (patch: Partial<Chart>) => set((c) => ({ ...c, ...patch }));
  function locate(clientX: number, clientY: number) {
    const p = new DOMPoint(clientX, clientY).matrixTransform(svg.current!.getScreenCTM()!.inverse());
    return { x: Math.min(640, Math.max(0, p.x)), y: Math.min(360, Math.max(0, p.y)) };
  }
  const valid = Boolean(run && points.length && rows.length <= 5000 && (!chart.versionId || chart.versionId === run.versionId));
  const recipe = {
    ...chart,
    method,
    caption,
    samplesSha256: run?.samplesSha256,
    claimMismatch,
    estimates: points.map((p) => ({ name: p.name, n: p.n, mean: p.mean, ci: p.ci })),
    metric,
    runId: run?.id ?? "",
    versionId: run?.versionId ?? "",
  };
  return (
    <div
      className={wideView ? "studio-stack chart-focus" : "studio-stack"}
      onKeyDown={(e) => {
        if (e.key === "Escape") focus(false);
      }}
    >
      <div className="studio-row">
        <Choice
          label={t("Run")}
          value={run?.id ?? ""}
          options={runs.map((r) => ({ value: r.id, label: r.id }))}
          onChange={(runId) => change({ runId, versionId: "", point: 0, metric: "", annotation: "", box: undefined })}
        />
        <Choice
          label={t("Metric")}
          value={metric}
          options={names.map((value) => ({ value, label: value }))}
          onChange={(metric) => change({ metric, point: 0, box: undefined, annotation: "" })}
        />
        {versions.length ? (
          <Choice
            label={t("Restore figure")}
            value={history}
            options={versions.map((e) => ({ value: e.id, label: e.title + " · " + new Date(e.createdAt).toLocaleString() }))}
            onChange={(id) => {
              const restored = chartOf(versions.find((e) => e.id === id)!.content);
              if (restored) {
                set(restored);
                setHistory(id);
              } else props.notify(t("Invalid figure recipe"));
            }}
          />
        ) : null}
      </div>
      {!valid ? (
        <p>{t("Select an intact result with numeric scores and at most 5,000 samples. Partial data are not plotted.")}</p>
      ) : (
        <div className="studio-grid">
          <Card>
            <div className="study-actions">
              <Button variant="outline" onClick={() => focus(!wideView)}>
                {wideView ? t("Exit focus mode") : t("Focus figure")}
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  focus(false);
                  inspect({ runId: run!.id, field: metric, value: points[chart.point]?.mean });
                }}
              >
                {t("Evidence inspector")}
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  focus(false);
                  askAssistant(
                    t("Investigate the selected figure region and trace unusual points to samples.") + "\n" + JSON.stringify(recipe),
                  );
                }}
              >
                {t("Ask assistant")}
              </Button>
            </div>
            <svg
              ref={svg}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                drag.current = locate(event.clientX, event.clientY);
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerCancel={() => {
                drag.current = null;
              }}
              onPointerUp={(event) => {
                if (!drag.current) return;
                const a = drag.current,
                  b = locate(event.clientX, event.clientY);
                drag.current = null;
                const point = Math.max(0, Math.min(points.length - 1, Math.floor((((a.x + b.x) / 2 - 76) * points.length) / 544)));
                const box =
                  Math.abs(a.x - b.x) > 5 && Math.abs(a.y - b.y) > 5
                    ? [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y)]
                    : undefined;
                change({ box, point });
              }}
              viewBox="0 0 640 360"
              width="640"
              height="360"
              xmlns="http://www.w3.org/2000/svg"
              className="h-auto w-full touch-none select-none"
              fontFamily="sans-serif"
              fill="#1f1a14"
            >
              <rect width="640" height="360" fill="#fff" />
              <text x="26" y="34" fontSize="19">
                {chart.title || metric}
              </text>
              {[0, 1, 2, 3, 4].map((n) => {
                const v = low + (n * (high - low || 1)) / 4;
                return (
                  <g key={n}>
                    <path d={`M76,${y(v)} H620`} stroke="#d9d2c5" />
                    <text x="68" y={y(v) + 4} fontSize="12" textAnchor="end">
                      {Number(v.toPrecision(3))}
                    </text>
                  </g>
                );
              })}
              {points.map((p, i) => (
                <g key={p.name} onClick={() => change({ point: i })} className="cursor-pointer">
                  {chart.raw
                    ? p.values.map((v, j) => (
                        <circle
                          key={j}
                          cx={x(i) + (((j * 17) % 29) - 14) * Math.min(1, 12 / points.length)}
                          cy={y(v)}
                          r="2"
                          fill={chart.color}
                          opacity=".24"
                        />
                      ))
                    : null}
                  {chart.interval && p.ci ? (
                    <line
                      x1={x(i)}
                      x2={x(i)}
                      y1={y(p.ci[0])}
                      y2={y(p.ci[1])}
                      stroke={chart.color}
                      strokeWidth="3"
                      strokeDasharray={chart.dashed ? "5 3" : undefined}
                    />
                  ) : null}
                  <circle cx={x(i)} cy={y(p.mean)} r="6" fill={chart.color}>
                    <title>{p.name + " · " + p.mean}</title>
                  </circle>
                  <text x={x(i)} y="305" textAnchor="middle" fontSize="11">
                    {p.name.slice(-Math.max(3, Math.floor(76 / points.length)))}
                  </text>
                  <text x={x(i)} y="320" textAnchor="middle" fontSize="11">
                    n={p.n}
                  </text>
                  {!chart.box && chart.point === i && chart.annotation ? (
                    <g>
                      <circle cx={x(i)} cy={y(p.mean)} r="12" stroke="#a8321f" fill="none" />
                      <text x={x(i)} y={y(p.mean) - 18} textAnchor="middle" fontSize="12">
                        {chart.annotation}
                      </text>
                    </g>
                  ) : null}
                </g>
              ))}
              {chart.box ? (
                <g stroke="#a8321f">
                  <rect x={chart.box[0]} y={chart.box[1]} width={chart.box[2]} height={chart.box[3]} fill="none" rx="5" strokeWidth="2" />
                  <text x={chart.box[0]} y={Math.max(14, chart.box[1] - 6)} stroke="none" fontSize="12">
                    {chart.annotation}
                  </text>
                </g>
              ) : null}
              <text x="24" y="347" fontSize="11">
                {metric} · {run?.id} {chart.interval ? "· " + caption : ""}
              </text>
            </svg>
            <p className="studio-note">{t("Drag to mark a region. Click to clear it. Repeated trials are averaged by sample ID.")}</p>
            {method === "paired-bootstrap" && (
              <p className="studio-note">
                {caption} · {points[0]?.mean} [{points[0]?.ci?.join(", ")}]
              </p>
            )}
            {claimMismatch && <p role="alert">{t("Reported interval or mean differs")}</p>}
            {method === "unverified" && <p role="alert">{t("Analysis not checked")}</p>}
            {method === "normal" && (
              <p className="studio-note">
                {t(
                  "Each point is a model mean. Intervals use 1.96 standard errors for independent samples, n ≥ 2. Errors and missing values are excluded.",
                )}
              </p>
            )}
            <div className="studio-row">
              <Button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const saved = await service.addEntry(project, "figure", chart.title || metric, JSON.stringify(recipe));
                    await props.refresh();
                    setHistory(saved.id);
                    return saved.title;
                  })
                }
              >
                {t("Save version")}
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const base = "exports/figure-" + crypto.randomUUID();
                    await service.exportFile(project, base + ".svg", new XMLSerializer().serializeToString(svg.current!));
                    await service.exportFile(
                      project,
                      base + ".json",
                      JSON.stringify(
                        {
                          recipe,
                          points,
                          command: version?.command,
                          inputs: version?.inputs,
                          design: version?.evaluation,
                          audit: run?.analysisCheck,
                          environment: (await service.evidence(project, run!.id)).reported?.config,
                        },
                        null,
                        2,
                      ),
                    );
                    await service.registerArtifact(project, { kind: "json", path: base + ".json", runId: run!.id });
                    return base + ".svg";
                  })
                }
              >
                SVG + JSON
              </Button>
              {(["png", "pdf"] as const).map((kind) => (
                <Button key={kind} disabled={busy} variant="outline" onClick={() => void act(() => download(svg.current!, chart, kind))}>
                  {kind.toUpperCase()}
                </Button>
              ))}
            </div>
            <span role="status">{notice}</span>
          </Card>
          <Card>
            <Field label={t("Title")}>
              <Input value={chart.title} onChange={(e) => change({ title: e.target.value })} />
            </Field>
            <Choice
              label={t("Annotate model")}
              value={String(chart.point)}
              options={points.map((p, i) => ({ label: p.name, value: String(i) }))}
              onChange={(v) => change({ point: Number(v) })}
            />
            <Field label={t("Annotation")}>
              <Input value={chart.annotation} onChange={(e) => change({ annotation: e.target.value })} />
            </Field>
            <div className="studio-row">
              <input type="color" aria-label={t("Figure color")} value={chart.color} onChange={(e) => change({ color: e.target.value })} />
              {(
                [
                  ["raw", t("Raw points")],
                  ["interval", method === "normal" ? "95% CI" : t("Planned interval")],
                  ["dashed", t("Dashed")],
                  ["wide", t("Double column")],
                ] as const
              ).map(([k, label]) => (
                <label key={k}>
                  <input type="checkbox" checked={chart[k]} onChange={(e) => change({ [k]: e.target.checked })} /> {label}
                </label>
              ))}
            </div>
            <Field label={t("Describe a style change for the assistant")}>
              <Input value={instruction} onChange={(e) => setInstruction(e.target.value)} />
            </Field>
            <Button
              disabled={busy || !instruction.trim()}
              onClick={() =>
                void act(async () => {
                  const agent = (await desktop.assistant.agent()).agent;
                  if (!agent) throw new Error(t("Connect a model"));
                  const chat = await desktop.assistant.newChat(agent, project, "Figure style");
                  let turn = await desktop.runs.start(
                    agent.id,
                    "Return only the edited JSON style. Keep keys and types. Color is #rrggbb. No tools.\n" +
                      JSON.stringify(recipe) +
                      "\n" +
                      instruction,
                    chat.id,
                    { mode: "ask" },
                  );
                  while (["queued", "running", "sleeping"].includes(turn.status)) {
                    await new Promise((resolve) => setTimeout(resolve, 1500));
                    turn = await desktop.runs.get(turn.id);
                  }
                  const result = chartOf(turn.output.replace(/^```(?:json)?|```$/g, "").trim());
                  if (!result || turn.status !== "completed") throw new Error(t("Invalid figure recipe"));
                  set({
                    ...recipe,
                    title: result.title,
                    annotation: result.annotation,
                    dashed: result.dashed,
                    raw: result.raw,
                    wide: result.wide,
                    color: result.color,
                    interval: result.interval,
                    runId: recipe.runId,
                    versionId: recipe.versionId,
                    metric,
                    point: recipe.point,
                  });
                })
              }
            >
              {t("Apply style")}
            </Button>
          </Card>
        </div>
      )}
    </div>
  );
}
