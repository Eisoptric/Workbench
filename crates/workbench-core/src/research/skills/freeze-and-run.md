---
name: freeze-and-run
description: Freeze an experiment, start a run and follow it to the end. Read before starting any run.
---
# Freeze and run

## The steps
```
research_run { action: "freeze", experiment: "<id>" }     → version, new
research_run { action: "start", version: "<id>" }         → run
research_wait { run: "<id>", seconds: 600 }               → ended, run, summary or resources
```
Repeat `research_wait` until `ended` is true. For a long run you need not hold the turn: say what you will do when it ends and stop there. This chat gets a report when the run ends, and a new turn to go on in.

## Freezing
A version holds the command, folder, seeds, evaluation, models, git commit, uncommitted files and input hashes. Freezing unchanged content returns the same version with `new: false`. A changed file makes the next version. Older versions and results stay as they are.

The data and scorer of each experiment's newest version become locked for agents.

## Before starting
Smoke test: same program, a few samples. Use an argument or environment variable in the command, so that the real run differs only there, and say which runs were smoke tests in a finding, so they are not confused with results.

## Starting
- `start` runs the version as it was frozen, an older one too, whatever the project has become since. When the project is no longer what was frozen, the run says `projectChanged: true`: it did not run your newer code. Freeze first to run what is there now.
- What a version keeps only by its hash (data, scorers and local weights that are not in git, and the edits in another repository inside the project) must still be the same. If it changed, `start` answers 409 and names it: put it back, or freeze a new version.
- The run reads its own checked snapshot of the version, not the folder: editing the project while it runs changes
  nothing it reads. What the version does not hold is reached by link and listed as uncontrolled. See `run-provenance`.
- It runs in the sandbox the version froze: writes only to `WORKBENCH_RUN_OUTPUT` and `TMPDIR`, no credentials, only the
  variables in `envNames`, and the network unless `sandbox.network` is false. A run that fails with "Operation not
  permitted" or "Read-only file system" tried to write its snapshot or the project: change the program, not the sandbox.
- A repeated call with the same `attempt` returns the same run and starts nothing. Use `attempt: 2` to run a version again deliberately.
- On Windows a run cannot be paused, and a host for remote runs has to be Linux or macOS.

## Several runs
```
research_run { action: "queue", version: "<id>", seeds: [11, 23, 47], minutes: 90 }     → queue
research_run { action: "queue", versions: ["<id>", "<id>"], parallel: 2, devices: ["0", "1"], keepGoing: true }
research_wait { queue: "<id>" }   research_read { what: "queue" }   research_run { action: "stop_queue", queue: "<id>" }
```
The app works through a queue by itself, also after your turn and across restarts, one batch at a time on each machine.
- Seeds become versions of the same experiment with that seed first, made from what the version froze. The program has to read `WORKBENCH_RUN_SEED`.
- `minutes` is the limit of each run. A run past it is stopped.
- `parallel` runs side by side. On this computer give each a GPU with `devices`, or they share one and may run out of memory. Check what is there first: `research_environment_action { action: "check" }`.
- The first run that does not complete ends the queue, so that a bug is not repeated for every seed. `keepGoing: true` when the runs are independent.
- `retry: true` tries a run once more when it failed before writing a sample. `place: "ssh"` or `"slurm"` uses the person's host.
- You hear once, when the whole queue has ended.

Smoke test one run before you queue many.

## Following
While it runs, `research_wait` gives resources: elapsed time, processor, memory, GPU, lines written, tokens. In the first minutes check:
- `samplesLines` is growing, at about the expected rate.
- The GPU is in use, if there should be one.
- `what: "log", stream: "stderr"` shows no repeating error.

Stop early if it is failing: `research_run { action: "stop", run }`. Complete samples are kept, and a run stopped for a reason outside it, such as a busy GPU, can be resumed later. To free the machine for a while without losing the run's place, pause it. See `pause-and-resume`.

## When it ends
Read, in order:
1. `status`. If it is not `completed`, see `run-failures`.
2. `error`, `warnings`, `inputsChanged`, `problems`, `sealIntact`. `inputsChanged` means a file in the run's snapshot was replaced during the run: treat the result as suspect. `sealIntact: false` means the samples changed after the run ended.
   `what: "evidence"` shows the three verdicts (execution, inputs, outputs), what is uncontrolled, and the Python and packages it ran with. A warning says when those are not the last completed run's.
3. The summary: scores and errors per model. Error counts first.
4. Samples. See `reading-samples`.

`completed` means it executed. It says nothing about the hypothesis.
