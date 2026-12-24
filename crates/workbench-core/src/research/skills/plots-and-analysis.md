---
name: plots-and-analysis
description: Analyse run outputs with scripts and make plots that do not mislead. Read when producing figures or tables.
---
# Analysis and plots

## Script it, and run it as an experiment
Keep analysis in a script in the project. The `analysis` kit has pandas and matplotlib. A figure or a number that goes into a report comes from an experiment that reads the finished runs, so that it leads to the script, the packages and the runs behind it:

```
research_write { collection: "experiments", fields: { title: "Figure 2", kind: "analysis", command: ".venv/bin/python figures/layers.py",
  inputs: { code: ["figures/layers.py"], runs: ["run_...", "run_..."] } } }     then freeze and start it
```
```python
import json, os, pandas as pd
frames = []
for run in os.environ["WORKBENCH_INPUT_RUNS"].split(","):
    folder = f".workbench/research/runs/{run}"            # the same path in the project and in a run
    rows = [json.loads(line) for line in open(f"{folder}/samples.jsonl")]
    frames.append(pd.json_normalize(rows).assign(run=run))  # run.json, metrics.jsonl and written/ are there too
# Save figures and a JSON of the numbers to os.environ["WORKBENCH_RUN_OUTPUT"].
```
- The version holds the hash of every file it read, and refuses to run again on others. A run of `kind: "analysis"` completes when it wrote a file; it needs no samples.
- Only runs that have ended, and only on this computer. Read there, never write.
- Give the numbers of the figure in the JSON as well: the check of a report's figures reads it (`research_read what=claims`).
- A version whose `runFilesAbsent` is not empty was frozen without those files of its runs, such as large ones left on a host. Say so beside the figure, or bring them and freeze again.
- While you are still exploring, run the script from the project: set `WORKBENCH_INPUT_RUNS` and `WORKBENCH_RUN_OUTPUT` yourself. Keep what it saves out of tracked folders: new untracked files make a new version next time.

To keep a figure or analysis JSON made elsewhere with its hash, see `analysis-outputs`.

## Plots
- **One axis.** Two scales on one plot mislead. Use two plots.
- **Show uncertainty**: intervals, or individual seeds as points.
- **Bars start at zero**, and only for quantities where zero means something. Use points otherwise.
- **Label axes with units**, and write n.
- **Show raw distributions** when comparing means, since a difference may come from a few samples.
- **Do not cherry-pick the range**: if you truncate, say why.
- Only put comparable runs together. See `evaluation-spec`.

## Tables
Round to what the interval justifies: `0.42 ± 0.05`, and not `0.4213`. Include n, the error count, and the run id.

## From analysis to claim
Every figure in a report names the analysis run that made it. If you explored many views, say so, and treat anything found that way as a lead that needs a new test.
