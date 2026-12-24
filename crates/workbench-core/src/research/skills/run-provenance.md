---
name: run-provenance
description: What a run's evidence shows and does not, and how a program reports its seed, models and resumed state. Read before citing a run.
---
# Run provenance

Every local run starts from its own snapshot of the version, made and checked before the command runs:
- Committed files come from git's own objects for the frozen commit, not from the folder.
- Uncommitted files come from the copies saved when the version was frozen, or are copied and checked.
- Declared data and scorers are copied in (copy-on-write where the disk can) and checked against the version's hashes.
- So an older version runs what it froze after the project has moved on, and the run says `projectChanged`. A file kept only
  by its hash that differs refuses the run before anything runs. Freeze a new version to run the new content.
- Top-level folders that are neither in the version nor declared (a `.venv`, a cache) are reached by link and listed as
  **uncontrolled**, and so is another repository inside the project, with its commit. Such a repository has to be at the
  version's commit, with the version's edits, or the run is refused and names the file.
- What was added to the project after the version, and git would commit, is left out and named in `leftOut`: look there
  first when an older version does not find a file.

## The sandbox
By default the program runs in the system sandbox (seatbelt on macOS, bubblewrap on Linux):
- The snapshot is read-only, new files included. Write outputs to `WORKBENCH_RUN_OUTPUT` (kept in the run's `written/`),
  scratch files to `TMPDIR`, and records to the `WORKBENCH_RUN_*` files. The shared caches (`~/.cache` and the like) stay
  writable so downloaded models are found again.
- The project's own copies of the version's files, its `.git` and `.workbench`, the app's data and credential folders
  (`~/.ssh`, `~/.aws`, `~/.netrc` …) cannot be read. Linked, uncontrolled folders can be read, not written.
- Only the environment variables the experiment's `envNames` lists, plus those that say where things are (`PATH`,
  `HOME`, `HF_HOME`, `CUDA_*` …), reach the program. A key it needs must be listed; only the person can add one.
- The network is allowed unless the experiment's `sandbox.network` is false. Only the person can allow it again, or turn
  the sandbox off (`sandbox.isolated: false`).
- On macOS the program cannot run setuid programs such as `ps`.
- Where the computer has no working sandbox (Linux without bubblewrap, say) the run goes ahead protected by
  read-only permissions only, and `observed.sandbox.unavailable` says why. Say so when you cite it.

## Reading the evidence
`research_read { what: "evidence", run }` answers three things, kept apart:
- `expected`: what the version says (command, commit, inputs, models, seeds).
- `observed`: what the app saw (the snapshot's files and hashes, how each input got there, what is uncontrolled, what
  changed during the run, the seeds passed, and `sandbox`: how the program was confined, whether it had the network,
  and the names of the variables it was given), and `python`: the interpreter's version and every package it has, asked
  just before the run started, with the commit of one installed from git. You get the ones that most often matter and
  `count`; `packages: true` lists them all. `by: "project"` means the command names no Python, so this is only the
  project's, and nothing is compared with it. `reason` says why nothing is known: the Python did not answer, or a program
  such as conda or a command such as `module load` chooses it. Name the environment's own Python in the command to have it.
- `reported`: what the program said about itself. `null` means it did not say. Never fill it in from `expected`.

And three verdicts:
- `execution`: whether the program ran to completion.
- `inputs`: `verified` (every input controlled and unchanged), `partial` (something uncontrolled or linked), `changed`
  or `unverified`.
- `outputs`: `sealed`, `incomplete`, `changed` (the samples no longer match their seal), or `none`.

Packages are recorded, not frozen: running a version again uses what is installed now. When a score moved between two runs
of one version, compare their `python` first; `packages: true` lists every package. A lock file declared as an
`environment` input is kept with the version, so the same packages can be installed from it again before a rerun. The app
neither installs it nor checks it against what is installed.

A hash shows which content a file had. It does not show that the program used it, or that the scorer or the
conclusion is right. Say so when you cite a run, and name what was uncontrolled.

## Reporting from the program
Write one JSON object per line to `WORKBENCH_RUN_REPORT`. Each kind is optional; whatever is not written stays unknown.
```python
import json, os

def report(**fields):
    path = os.environ.get("WORKBENCH_RUN_REPORT")
    if path:
        with open(path, "a", encoding="utf-8") as out:
            out.write(json.dumps(fields) + "\n")

seed = int(os.environ.get("WORKBENCH_RUN_SEED", "0"))
random.seed(seed); numpy.random.seed(seed); torch.manual_seed(seed)
report(kind="seed", value=seed, applied=["python", "numpy", "torch"])
report(kind="model", source="huggingface", id=name, revision=model.config._commit_hash)
report(kind="config", resolved=config_as_dict)
report(kind="resume", checkpoint=path, restored=["weights", "optimizer", "scheduler", "step", "rng:cpu", "rng:cuda"])
```
- `WORKBENCH_RUN_SEED` is the version's first seed and `WORKBENCH_RUN_SEEDS` all of them. The app passes them; only the
  program can say it applied them.
- Report the model revision the library actually loaded, not the one you asked for.
- For a resumed run, report what was restored, and only that. A run that restored only the weights is not the same as
  one that restored the optimizer and random state, and `torch.get_rng_state()` is the CPU generator alone: name the
  CUDA devices' state (`rng:cuda`) only when `torch.cuda.set_rng_state_all()` put it back, and list what the checkpoint
  held but the program could not restore under `notRestored`.
