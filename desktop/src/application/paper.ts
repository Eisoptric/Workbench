import template from "../../../crates/workbench-core/src/research/templates/compile_paper.sh?raw";
import indexer from "./paper-map.sh?raw";
import { paperScript, validTexPath, type Position } from "../domain/paper.ts";
import { isRunActive } from "../domain/research.js";
import type { ResearchService } from "./research.js";

export interface BuildTarget {
  path: string;
  engine: string;
  runner: string;
  revision: string;
  experimentId: string;
}

/** A paper is an ordinary isolated experiment. Use fresh runner paths and never reuse a project's build command. */
export async function compilePaper(
  service: ResearchService,
  project: string,
  path: string,
  revision: string,
  engine: "pdflatex" | "xelatex",
  target: { current: BuildTarget | null },
  started: (id: string) => void,
) {
  if (!validTexPath(path)) throw new Error("Invalid .tex path");
  if (!target.current || target.current.path !== path || target.current.engine !== engine) {
    const runner = "studio/compile-" + crypto.randomUUID() + ".sh";
    const script = await service.writeSource(project, runner, paperScript(template, indexer), null);
    const draft = await service.createExperiment(project, {
      title: "LaTeX · " + path,
      command: `sh ${runner} ${path} ${engine}`,
      inputs: { code: [runner, path] },
      sandbox: { isolated: true, network: false },
    });
    target.current = { path, engine, runner, revision: script.revision, experimentId: draft.id };
  }
  const build = target.current;
  const version = await service.freeze(project, build.experimentId);
  if (
    version.command !== `sh ${build.runner} ${path} ${engine}` ||
    version.sandbox?.isolated !== true ||
    version.sandbox.network !== false ||
    version.envNames?.length ||
    !version.inputs?.some((item) => item.path === build.runner && item.sha256 === build.revision) ||
    !version.inputs?.some((item) => item.path === path && item.sha256 === revision)
  ) {
    throw new Error("Build sources or settings changed. Reopen the paper before compiling.");
  }
  let run = await service.startRun(project, version.id, crypto.randomUUID());
  started(run.id);
  while (isRunActive(run.status)) {
    await new Promise((done) => setTimeout(done, 1000));
    run = await service.run(project, run.id);
  }
  if (run.status !== "completed") throw new Error(run.error || (await service.log(project, run.id, "stderr")).text || run.status);
  const { items } = await service.importArtifactManifest(project, run.id);
  const pdf = items.find((a) => a.mime === "application/pdf");
  if (!pdf) throw new Error("No PDF produced");
  const map = items.find((a) => a.sourcePath?.endsWith("/positions.json"));
  const bytes = async (id: string) => Uint8Array.from(atob((await service.artifactContent(project, id)).data), (c) => c.charCodeAt(0));
  const rows: Position[] = map ? JSON.parse(new TextDecoder().decode(await bytes(map.id))) : [];
  return { pdf: await bytes(pdf.id), rows, run: run.id };
}
