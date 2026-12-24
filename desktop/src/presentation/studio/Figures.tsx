import { useStudy } from "../shell/StudyContext.js";
import { askAssistant } from "../../application/assistant-requests.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { desktop } from "../../application/desktop.js";
import { when } from "../../application/when.js";
import { chartOf, distinctNames, figureResult, figureTicks, fitNames, meanDot, printPdf, printPng, sharedName, textWidth, type Chart } from "../../domain/figure.js";
import type { SampleLine } from "../../domain/research.js";
import {
  isResult,
  runHasResults, sampleModel, scoreNumber, scoreText } from "../../domain/research.js";
import { t } from "../../domain/i18n.js";
import { Button } from "../ui/base/Button.js";
import { CheckboxField } from "../ui/base/Checkbox.js";
import { Choice, Field } from "../ui/base/Field.js";
import { Input } from "../ui/base/Input.js";
import { Notice } from "../ui/base/Notice.js";
import { useAction, type StudioProps } from "./shared.js";
import { runChoices } from "./Trials.js";

const service = desktop.research;
/** A figure is drawn for paper: it wears the light theme's inks in both, and says so in the SVG itself, not in a stylesheet. */
const PAPER = { ink: "#1f1a14", quiet: "#5e5446", line: "#e5dfd4", zero: "#8a7f6e", mark: "#a8321f" };
/** No samples yet: one list, so that what is worked out from it is not worked out again. */
const NONE: SampleLine[] = [];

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

type Place = { x: number; y: number };

/** The region between two corners, unless they are so close that it was a press. */
function regionOf(a: Place, b: Place): number[] | undefined {
  const width = Math.abs(a.x - b.x);
  const height = Math.abs(a.y - b.y);
  return width > 5 && height > 5 ? [Math.min(a.x, b.x), Math.min(a.y, b.y), width, height] : undefined;
}

/** A person's words on the figure, kept readable over its points by a white edge drawn under them. */
function Note(props: { text: string; size: number; left: number; y: number }) {
  const place = { x: Math.max(24, Math.min(620 - textWidth(props.text) * props.size, props.left)), y: props.y, fontSize: props.size };
  return (
    <>
      <text {...place} fill="#fff" stroke="#fff" strokeWidth="5" strokeLinejoin="round" aria-hidden="true">
        {props.text}
      </text>
      <text {...place}>{props.text}</text>
    </>
  );
}

/** A frozen run, point annotations and a versioned recipe. No interpolation between unrelated experiments. */
export function Figures(props: StudioProps) {
  const { inspect, lists } = useStudy();
  const [wideView, focus] = useState(false);
  const runs = props.records.runs.filter((run) => runHasResults(run.status) && isResult(run) && run.sealIntact !== false);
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
  const drag = useRef<Place | null>(null);
  /** The region while it is being drawn. */
  const [region, draw] = useState<number[]>();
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
          if (!live) return;
          setData({ id: run.id, items: [] });
          props.notify(String(e));
        });
    return () => {
      live = false;
    };
  }, [project, run?.id]);
  const loading = Boolean(run && data?.id !== run.id);
  const rows = data && !loading ? data.items : NONE;
  const metrics = useMemo(() => [...new Set(rows.flatMap((row) => Object.keys(row.scores ?? {}).filter((k) => scoreNumber(row.scores?.[k]) !== null)))], [rows]);
  const version = props.records.versions.find((v) => v.id === run?.versionId);
  const primary = version?.evaluation?.analysis?.score ?? run?.analysisCheck?.spec?.score;
  const metric = chart.metric || (primary && metrics.includes(primary) ? primary : metrics[0]) || "";
  const { points, caption, method, claimMismatch } = useMemo(() => figureResult(rows, metric, run, primary), [rows, metric, run, primary]);
  const values = points.flatMap((p) => [...(chart.raw ? p.values : []), p.mean, ...(chart.interval && p.ci ? p.ci : [])]);
  const low = Math.min(...values, 0);
  const high = Math.max(...values, 0);
  const y = (v: number) => 283 - (207 * (v - low)) / (high - low || 1);
  const slot = 544 / points.length;
  const x = (i: number) => 76 + slot * (i + 0.5);
  /** An interval: its line, and a cap across either end. */
  const stem = (at: number, ci: number[]) => `M${at},${y(ci[0])}V${y(ci[1])}`;
  const ends = (at: number, ci: number[]) => ci.map((end) => `M${at - 8 * scale},${y(end)}h${16 * scale}`).join("");
  const versions = props.records.entries.filter((e) => e.kind === "figure");
  const change = (patch: Partial<Chart>) => set((c) => ({ ...c, ...patch }));
  function locate(clientX: number, clientY: number) {
    const p = new DOMPoint(clientX, clientY).matrixTransform(svg.current!.getScreenCTM()!.inverse());
    return { x: Math.min(640, Math.max(0, p.x)), y: Math.min(360, Math.max(0, p.y)) };
  }
  const valid = Boolean(run && points.length && rows.length <= 5000 && (!chart.versionId || chart.versionId === run.versionId));

  // Models go by their names. Lines that name no model, of a version that has several or none, stay a dash.
  const models = points.map((p) => sampleModel(p.name === "—" ? null : p.name, version, lists.models ?? []));
  const unnamed = points.map((p) => p.name === "—" && version?.models?.length !== 1);
  const named = distinctNames(
    models.map((model, i) => (unnamed[i] ? "—" : model.name)),
    points.map((p) => p.name),
  );
  const { shared, own } = sharedName(named);
  // Printed twice as wide, the same drawing comes out alike with its type and its marks a size smaller.
  const scale = chart.wide ? 0.8 : 1;
  const names = points.length === 1 && unnamed[0] ? [""] : own;
  const oneLine = fitNames(names, slot, 16 * scale);
  // Names too long for their place go on two lines. One count that holds for all of them is then said once, with the source; others
  // follow the names on a line of their own.
  const inTwo = points.length > 1 && oneLine.names.some((name, i) => name !== names[i]);
  const oneCount = inTwo && points.every((p) => p.n === points[0].n);
  const foot = inTwo && !oneCount ? { names: 300, counts: 331, source: 347 } : { names: 304, counts: 323, source: 343 };
  const under = inTwo ? fitNames(names, slot, 16 * scale, 2) : oneLine;
  const counts = points.map((p) => "n = " + p.n.toLocaleString("en-US"));
  const roomy = Math.max(...counts.map(textWidth)) * 14 * scale + 8 <= slot * under.every;
  const title = chart.title || metric;
  // What is measured, unless it is the title, and what every model's name begins with.
  const subtitle = [chart.title ? metric : "", shared].filter(Boolean).join(" · ");
  // How tall each interval is drawn. One that the dot of its mean would cover is left out, and the figure says so.
  const heights = points.map((p) => (chart.interval && p.ci ? Math.abs(y(p.ci[0]) - y(p.ci[1])) / scale : null));
  const dot = meanDot(heights.filter((height) => height !== null));
  const drawn = (i: number) => heights[i] !== null && heights[i] >= dot.hidden;
  const covered = points.some((_, i) => heights[i] !== null && !drawn(i));
  const source = [run?.id, chart.interval ? caption : "", oneCount ? counts[0] + " each" : "", covered ? "intervals shorter than their dot are not drawn" : ""].filter(Boolean).join(" · ");
  const fit = (text: string, size: number) => Math.min(size * scale, 590 / (textWidth(text) || 1));
  const box = region ?? chart.box;
  const recipe = {
    ...chart,
    method,
    caption,
    samplesSha256: run?.samplesSha256,
    claimMismatch,
    estimates: points.map((p, i) => ({ id: p.name, name: named[i], n: p.n, mean: p.mean, ci: p.ci })),
    metric,
    runId: run?.id ?? "",
    versionId: run?.versionId ?? "",
  };
  // What a region marked on the drawing says. It stands with the drawing also where that has the whole window.
  const annotation = (
    <div className="studio-row">
      <Choice
        label={t("Annotate model")}
        value={String(chart.point)}
        options={points.map((p, i) => ({ value: String(i), label: unnamed[i] ? models[i].name : named[i], hint: models[i].note ?? p.name }))}
        onChange={(v) => change({ point: Number(v) })}
      />
      <Field label={t("Annotation")}>
        <Input value={chart.annotation} onChange={(e) => change({ annotation: e.target.value })} />
      </Field>
    </div>
  );
  // Thousands of dots are drawn once, and not again for every letter of a title.
  const dots = useMemo(
    () =>
      chart.raw ? (
        <g fill={chart.color} fillOpacity=".24">
          {points.map((p, i) => (
            <g key={p.name}>
              {p.values.map((v, j) => (
                <circle key={j} cx={x(i) + (((j * 17) % 29) - 14) * Math.min(1, 12 / points.length)} cy={y(v)} r={2 * scale} />
              ))}
            </g>
          ))}
        </g>
      ) : null,
    [points, chart.raw, chart.color, low, high, scale],
  );
  return (
    <div
      className={wideView ? "chart-focus" : undefined}
      onKeyDown={(e) => {
        if (e.key === "Escape") focus(false);
      }}
    >
      <div className="studio-grid">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="studio-row">
            <Choice
              label={t("Run")}
              className="flex-[4_1_280px]"
              value={run?.id ?? ""}
              options={runChoices(props.records, runs)}
              onChange={(runId) => change({ runId, versionId: "", point: 0, metric: "", annotation: "", box: undefined })}
            />
            <Choice
              label={t("Metric")}
              value={metric}
              options={metrics.map((value) => ({ value, label: value }))}
              onChange={(metric) => change({ metric, point: 0, box: undefined, annotation: "" })}
            />
          </div>
          {!valid ? (
            <p className="grid min-h-56 place-items-center rounded-lg bg-card p-8 text-center text-muted-foreground" role="status">
              {loading ? t("Loading…") : t("Select an intact result with numeric scores and at most 5,000 samples. Partial data are not plotted.")}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="small" onClick={() => focus(!wideView)}>
                  {wideView ? t("Exit focus mode") : t("Focus figure")}
                </Button>
                <Button
                  variant="outline"
                  size="small"
                  onClick={() => {
                    focus(false);
                    inspect({ runId: run!.id, field: metric, value: points[chart.point]?.mean });
                  }}
                >
                  {t("Evidence inspector")}
                </Button>
                <Button
                  variant="outline"
                  size="small"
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
              <figure className="m-0 flex flex-col gap-2.5">
                <svg
                  ref={svg}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    drag.current = locate(event.clientX, event.clientY);
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerMove={(event) => {
                    if (drag.current) draw(regionOf(drag.current, locate(event.clientX, event.clientY)));
                  }}
                  onPointerCancel={() => {
                    drag.current = null;
                    draw(undefined);
                  }}
                  onPointerUp={(event) => {
                    if (!drag.current) return;
                    const a = drag.current,
                      b = locate(event.clientX, event.clientY);
                    drag.current = null;
                    draw(undefined);
                    const point = Math.max(0, Math.min(points.length - 1, Math.floor((((a.x + b.x) / 2 - 76) * points.length) / 544)));
                    change({ box: regionOf(a, b), point });
                  }}
                  viewBox="0 0 640 360"
                  width="640"
                  height="360"
                  xmlns="http://www.w3.org/2000/svg"
                  className="block h-auto w-full cursor-crosshair touch-none rounded-lg border border-border select-none"
                  fontFamily="Helvetica, Arial, sans-serif"
                  fill={PAPER.ink}
                >
                  <rect width="640" height="360" fill="#fff" />
                  <text x="24" y="34" fontSize={fit(title, 19)} fontWeight="600">
                    {title}
                  </text>
                  {subtitle ? (
                    <text x="24" y={34 + 20 * scale} fontSize={Math.min(fit(subtitle, 15), fit(title, 19) * 0.8)} fill={PAPER.quiet}>
                      {subtitle}
                    </text>
                  ) : null}
                  {figureTicks(low, high).map((tick) => (
                    <g key={tick.value}>
                      <path d={`M76,${y(tick.value)} H620`} stroke={tick.value ? PAPER.line : PAPER.zero} />
                      <text x="66" y={y(tick.value) + 5.5 * scale} fontSize={16 * scale} textAnchor="end" fill={PAPER.quiet}>
                        {tick.text}
                      </text>
                    </g>
                  ))}
                  {dots}
                  {points.map((p, i) => (
                    <g key={p.name} onClick={() => change({ point: i })}>
                      <title>{[models[i].name, p.mean, counts[i]].join(" · ")}</title>
                      {p.ci && drawn(i) ? (
                        <g stroke={chart.color} strokeWidth={2 * scale}>
                          <path d={ends(x(i), p.ci) + stem(x(i), p.ci)} stroke="#fff" strokeWidth={5 * scale} strokeLinecap="round" />
                          <path d={stem(x(i), p.ci)} strokeDasharray={chart.dashed ? "5 3" : undefined} />
                          <path d={ends(x(i), p.ci)} />
                        </g>
                      ) : null}
                      <circle cx={x(i)} cy={y(p.mean)} r={dot.radius * scale} fill={chart.color} stroke="#fff" strokeWidth={1.5 * scale} />
                      {i % under.every ? null : (
                        <g textAnchor="middle">
                          {under.names[i].split("\n").map((line, row) => (
                            <text key={row} x={x(i)} y={foot.names + row * 1.2 * under.size} fontSize={under.size}>
                              {line}
                            </text>
                          ))}
                          {oneCount ? null : (
                            <text x={x(i)} y={under.names[i] ? foot.counts : foot.names} fontSize={14 * scale} fill={PAPER.quiet}>
                              {roomy ? counts[i] : p.n.toLocaleString("en-US")}
                            </text>
                          )}
                        </g>
                      )}
                    </g>
                  ))}
                  {roomy || oneCount ? null : (
                    <text x="66" y={foot.counts} fontSize={14 * scale} textAnchor="end" fill={PAPER.quiet}>
                      n
                    </text>
                  )}
                  {box ? <rect x={box[0]} y={box[1]} width={box[2]} height={box[3]} rx="5" fill="none" stroke={PAPER.mark} strokeWidth="1.5" /> : null}
                  {box && chart.annotation ? <Note text={chart.annotation} size={15 * scale} left={box[0]} y={Math.max(16, box[1] - 7)} /> : null}
                  {!box && chart.annotation && points[chart.point] ? (
                    <g>
                      <circle cx={x(chart.point)} cy={y(points[chart.point].mean)} r="12" stroke={PAPER.mark} strokeWidth="1.5" fill="none" />
                      <Note
                        text={chart.annotation}
                        size={15 * scale}
                        left={x(chart.point) - (textWidth(chart.annotation) * 15 * scale) / 2}
                        y={y(points[chart.point].mean) > 100 ? y(points[chart.point].mean) - 19 : y(points[chart.point].mean) + 29}
                      />
                    </g>
                  ) : null}
                  <text x="24" y={foot.source} fontSize={fit(source, 14)} fill={PAPER.quiet}>
                    {source}
                  </text>
                </svg>
                <figcaption className="studio-note">
                  {t("Drag to mark a region. Click to clear it. Repeated trials are averaged by sample ID.")}
                  {method === "normal" ? (
                    <span className="block">
                      {t("Each point is a model mean. Intervals use 1.96 standard errors for independent samples, n ≥ 2. Errors and missing values are excluded.").replace("n ≥ 2", "n\u00a0≥\u00a02")}
                    </span>
                  ) : null}
                  {method === "paired-bootstrap" ? (
                    <span className="block" title={[points[0]?.mean, points[0]?.ci?.join(", ")].join(" · ")}>
                      {caption} · {scoreText(points[0]?.mean)} [{points[0]?.ci?.map(scoreText).join(", ")}]
                    </span>
                  ) : null}
                </figcaption>
              </figure>
              {wideView ? annotation : null}
              {claimMismatch ? <Notice tone="bad">{t("Reported interval or mean differs")}</Notice> : null}
              {method === "unverified" ? (
                <Notice tone="wait" role="alert">
                  {t("Analysis not checked")}
                </Notice>
              ) : null}
              <div className="study-actions">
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
                <small role="status">{notice}</small>
              </div>
            </>
          )}
        </div>
        {wideView ? null : (
          <div className="flex min-w-0 flex-col gap-4">
            {versions.length ? (
              <Choice
                label={t("Restore figure")}
                value={history}
                options={versions.map((e) => ({ value: e.id, label: e.title + " · " + when(e.createdAt) }))}
                onChange={(id) => {
                  const restored = chartOf(versions.find((e) => e.id === id)!.content);
                  if (restored) {
                    set(restored);
                    setHistory(id);
                  } else props.notify(t("Invalid figure recipe"));
                }}
              />
            ) : null}
            {valid ? (
              <>
                <div className="flex items-end gap-2">
                  <Field className="flex-1" label={t("Title")}>
                    <Input value={chart.title} placeholder={metric} onChange={(e) => change({ title: e.target.value })} />
                  </Field>
                  <input type="color" aria-label={t("Figure color")} title={t("Figure color")} value={chart.color} onChange={(e) => change({ color: e.target.value })} />
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
                  {(
                    [
                      ["raw", t("Raw points")],
                      ["interval", method === "normal" ? "95% CI" : t("Planned interval")],
                      ["dashed", t("Dashed")],
                      ["wide", t("Double column")],
                    ] as const
                  ).map(([k, label]) => (
                    <CheckboxField key={k} checked={chart[k]} onCheckedChange={(on) => change({ [k]: on })}>
                      {label}
                    </CheckboxField>
                  ))}
                </div>
                {annotation}
                <div className="mt-2 flex items-end gap-2 border-t border-border pt-5">
                  <Field className="flex-1" label={t("Describe a style change for the assistant")}>
                    <Input value={instruction} onChange={(e) => setInstruction(e.target.value)} />
                  </Field>
                  <Button
                    variant="outline"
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
                </div>
              </>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
