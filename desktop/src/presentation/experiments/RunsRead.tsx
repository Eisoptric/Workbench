import { when } from "../../application/when.js";
import { t } from "../../domain/i18n.js";
import { isRunActive, runStatusLabel, type ExperimentDraft, type ExperimentRun, type FrozenVersion } from "../../domain/research.js";
import { Row } from "../home/Row.js";
import { Button } from "../ui/base/Button.js";
import { Choice } from "../ui/base/Field.js";

const MUTED = "text-xs text-muted-foreground";

/** The finished runs that the next version reads: their samples, metrics and files, each by its hash. */
export function RunsRead(props: { draft: ExperimentDraft; drafts: ExperimentDraft[]; versions: FrozenVersion[]; runs: ExperimentRun[]; save: (inputs: ExperimentDraft["inputs"]) => Promise<void> }) {
  const { draft, runs } = props;
  const chosen = draft.inputs?.runs ?? [];
  const nameOf = (id: string) => {
    const run = runs.find((item) => item.id === id);
    const version = props.versions.find((item) => item.id === run?.versionId);
    const title = props.drafts.find((item) => item.id === run?.experimentId)?.title;
    return title ? `${title} v${version?.number ?? "?"}` : id;
  };
  const save = (next: string[]) => void props.save({ ...draft.inputs, runs: next });
  const free = runs.filter((run) => !isRunActive(run.status) && run.experimentId !== draft.id && !chosen.includes(run.id)).reverse();
  return (
    <>
      <p className="mb-2 max-w-[46rem] text-sm text-muted-foreground">
        {t("For a figure or a number that comes from several runs. The program finds each run's samples, metrics and files under .workbench/research/runs, as they are in the project, and their IDs in WORKBENCH_INPUT_RUNS.")}
      </p>
      {chosen.map((id) => (
        <Row key={id}>
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{nameOf(id)}</span>
            <code className={MUTED}>{id}</code>
          </span>
          <Button variant="ghost" size="small" className="text-muted-foreground" onClick={() => save(chosen.filter((item) => item !== id))}>
            {t("Remove")}
          </Button>
        </Row>
      ))}
      {free.length ? (
        <Choice
          label={t("Add a run")}
          className="mt-3 max-w-md"
          value=""
          options={free.map((run) => ({ value: run.id, label: `${nameOf(run.id)} · ${when(run.createdAt)}`, hint: `${run.id.slice(-8)} · ${runStatusLabel(run.status)}` }))}
          onChange={(id) => save([...chosen, id])}
        />
      ) : (
        <p className={MUTED}>{t("No other experiment has a finished run yet.")}</p>
      )}
    </>
  );
}
