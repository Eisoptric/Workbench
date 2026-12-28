# The research workbench's contract

What Eisoptric Workbench's research records and experiment runs promise, and what they do not. Tests in
`contract/research-*.test.mjs` hold the runtime to it.

## Where records live

A project's records are plain files in `<project>/.workbench/research/`, readable without Eisoptric Workbench:

```
.gitignore         one line, *
questions/<id>.json
studio/<id>.json            plans, reading notes, reviews, reports and figure recipes
hypotheses/<id>.json
experiments/<id>.json      a draft, which keeps changing
versions/<id>.json         a frozen experiment, which never changes
models/<id>.json
findings/<id>.json
labels/<run id>.json       the user's labels, kept apart from scores
counterexamples/<id>.json  a run's sample kept for later
policy.json                the locks
events.jsonl               refusals, unexplained changes and accepted Approve changes
objects/<sha256>           saved copies of source files
runs/<id>/run.json
runs/<id>/samples.jsonl    the only output that counts as samples
runs/<id>/stdout.log, stderr.log
```

There are two roots. The record root is always the project's main folder, so chats in different worktrees share one
set of records. The source root is where a run's code is: the main folder, or the worktree of the chat a request names.
A client names a project and a chat, never a path to either root. A symbolic link at `.workbench` or
`.workbench/research` is refused rather than followed.

Records hold environment variable names and lock file fingerprints, never credential values.

### Git

Eisoptric Workbench writes the `.gitignore` above, so records do not make the project dirty, do not block merging a chat, and do not
change when a branch does. To share records, export them. Removing that `.gitignore` is allowed; tracked records that
keep changing then make Eisoptric Workbench's merge refuse with "uncommitted changes".

## Saving

Every record has `schemaVersion`, `revision`, `id`, `createdAt` and `updatedAt`, all set by the runtime.

- A change must carry the `expectedRevision` it was based on. A stale one gets 409 and changes nothing.
- A file is written to a temporary file in its own folder and renamed over the old one, so a crash leaves the old or the
  new record, never half of one.
- A file that cannot be parsed, or that has a newer `schemaVersion`, is reported and never overwritten.
- Writes go through one lock per project in one runtime. Two runtimes writing to one project are not protected.

## Objects

```
Question ← Hypothesis ← Experiment (draft) ← ExperimentVersion ← Run → samples, labels
                                                  ↑                 ↑
                                                Model            Finding
```

- A hypothesis has a `verdict`: `undecided`, `supported`, `refuted` or `inconclusive`. A run's `status` says whether it
  executed. Neither one changes the other.
- A finding's `kind` is `observation`, `ai_suggestion` or `conclusion`. It may name the runs it came from.
- What a question, a hypothesis or a finding said before a change stays with it in `earlier` (`revision`, `until`, the words
  or the verdict, and `by`), the first and the last 49. Only the runtime writes it. `titleBy` says who worded a question or
  a hypothesis, `person` or `assistant`.
- A model has a `source` (a name or a local path) and a `weightsRevision`. Only a full commit (40 hex digits) or hash
  (64) pins it. One with no revision, or a name that can move such as `main`, `latest` or a short commit, is
  `floating`, and a run on it says so. A version's models also say their `revisionKind` (`commit`, `hash`, `name`,
  `none`). A model whose source is a file or folder on this computer is hashed when the version is frozen
  (`weightsSha256`, a folder by each file's path and hash) and checked again when a run starts. Versions frozen before
  these fields were recorded still start when nothing they held changed. A hub model's weights are not read: its
  identity is its revision. Roles (`base`, `reference`, `policy`) belong to an experiment's use of a model, since one set of weights can
  play different roles in different experiments.

## Freezing

A version is everything that decides what a run computes:

- the command, working directory, seeds and names of environment variables;
- the `EvaluationSpec`: dataset and split, sample set, scorer, prompt format, chat template, generation settings;
- the models and their roles, sources and revisions;
- the git commit, or none outside git;
- every uncommitted and untracked file, as a saved copy up to 5 MiB each and 200 MiB in all, and by hash beyond that. A
  copy of a file that can be run says so (`executable`);
- another repository inside the project, a submodule included, by its commit and the files in it that differ from that,
  each with its hash (`changes`; more than 200 by one hash of them all, `changesSha256`). Its files are not kept: a run
  reads them where they are. A submodule that was never fetched is recorded as such (`fetched: false`) and is an empty
  folder in a run. The project's own other worktrees that lie in its folder are no part of a version;
- outside git, the declared code inputs the same way;
- the declared inputs as written, and the size and SHA-256 of every file in them (`code`, `data`, `scorer`,
  `environment`). Data and scorers are not copied;
- the finished runs it reads (`runs`, by id): the size and hash of each run's `run.json`, `samples.jsonl` (which has to
  be as it was sealed), `metrics.jsonl`, `report.jsonl` and the files it wrote, at most 500, listed with the role
  `run`. A run of the version has copies of them at the paths they have in the project,
  `.workbench/research/runs/<id>/`, and the ids in `WORKBENCH_INPUT_RUNS`. A host has no such runs, so the version runs
  on this computer only. Freezing brings files of up to 16 MiB that such a run left on its host. Those that are still
  not here are named in the version's `runFilesAbsent`, and each run of it has a warning. An experiment whose runs
  another one reads is not deleted (409).

What programs leave in a folder they only read (`__pycache__`, `.DS_Store`, a package's `.egg-info`, the `.git` of a
clone …) counts neither as part of a declared folder nor of a model's weights. A repository inside the project may come
from anyone, so git is asked about it with its own settings, filters and hooks set aside: a look at it runs nothing.
The project's own repository is read and copied without the filters its own settings name, except Git LFS; filters from
the user's git settings do run.

Freezing the same content again returns the same version. Different content makes the next version. Working files stay
free to change: nothing is locked by having been frozen, and the next run freezes what is there then. Older versions and
their results do not change.

A version whose input is missing cannot be created, and says which input.

An experiment's `kind` says what a run has to leave to count as `completed`: scored samples (`evaluation`, the default),
training metrics or samples (`training`), or any file it wrote (`analysis`), such as a figure from several runs.

## Comparing

Two runs compare only through their `EvaluationSpec`. The answer is `comparable`, `not_comparable` with the fields that
differ, or `unknown` with the fields that are missing. Training data is not part of it: pretraining, SFT and DPO are
meant to differ. A version's `data` and `scorer` inputs are the evaluation's files, and files that changed under the same
name make two versions `not_comparable`. Declare training data elsewhere, on the model that came from it.

### Paired behavior changes

`POST .../research/comparisons` takes `left` and `right` (`runId`, optional `modelId`), `scorer`, optional
`higherIsBetter` (default true) and `sliceField` (default `category`). Each side selects one model; ambiguous runs are
refused. Only sealed bytes are read and their hash must still match. Each side is bounded to 64 MiB and 100,000 samples.

Pairs match `sampleId` and `trial`, then require identical known inputs, a finite numeric score on both sides, no error,
and no generated row identity. Missing sides, input mismatches, errors and other exclusions are counted separately.
Delta is right minus left; the chosen score direction decides improvement. The mean weights each sample ID equally
after averaging its trials. The conservative 95% paired t interval treats sample IDs as independent, assumes approximately
normal prompt means, has no multiple-comparison correction, and does not express uncertainty across training seeds.
A run whose inputs changed while it ran (`inputsChanged`) no longer measured what its version froze: a comparison with
it is `not_comparable`, naming the changed inputs, here, in the score chart and when one sample is read across runs.
True and false count as one and zero, as they do in a mean.
Unknown or different evaluation conditions, or fewer than two independent sample IDs, omit the interval. Differences
remain descriptive. Category slices use the left sample's metadata when present.

`only` and `slice` filter before paging; `cursor` indexes the filtered rows, 200 per page. `save: true` and optional `title`
save every regression in the selected slice as a `counterexample_sets` record, including members beyond the visible page,
the original request, summary, method note and source digests. Scores and labels are never modified. Saved memberships
remain readable; recomputing their original request checks the source seals again.

## Checking a text's figures

`POST .../research/claims` takes a `text` (1 MiB at most), such as an answer or a report, and says which of its figures the
records hold. No model takes part and nothing leaves the computer. It reads numbers and not what is said about them, so a
figure that is found may still be said of the wrong thing.

- A figure is a number with decimals, a percentage, a difference in points, a count of samples ("120 samples", "n =
  120") or a share of them ("93 of 120"), whatever Markdown, HTML or LaTeX is around it. Where two numbers share a unit
  ("64.7–77.3%"), it counts for both, and a power of ten belongs to the number before it ("1.2 × 10⁻³"). Other whole
  numbers are left out, and so are code between fences, names with digits in them, identifiers, dates, versions,
  section numbers, bounds (`p < 0.05`), confidence levels, and amounts of time, size or money. `passed` has the
  decimals and percentages left out for one of these, 40 at most, as one may be a result after all, with the settings
  and ratios that are not in the records. At most 300 are looked for; `more` counts the rest.
- It is found when a number of the records, rounded as the figure is, equals it. Signs are not compared, as words often
  carry them. A share of one also matches its percentage, and a count of so many out of so many its share. A count is
  never a difference in points.
- The runs a text names, by their own id or by their version's or experiment's, are what it is about. The 12 newest are
  read whole: means, counts and errors, the planned estimate, training metrics (first, last, lowest, highest), 20 of
  the files each wrote (small JSON first, no pictures; 5,000 numbers of each, those of long lists last) and the JSON
  analyses kept with them, their settings and their log. 60 more are read by their means, counts and metrics. So are
  the averages over an experiment's completed runs with their standard deviation, and the differences between runs and
  between averages (past 6, each with the oldest alone). For what is still not found, up to 12 comparisons of their
  samples are made, those with the oldest run first, and 40 other runs are looked at by their means, counts and
  metrics. A text that names no run is taken to be about the 6 newest, and with them all completed runs of their
  experiments while these are 36 at most, as an average over seeds is of them all.
- Each of `figures` has `text`, `context`, `found` and `as`: `is` (`mean`, `average`, `estimate`, `paired`, `count`,
  `difference`, `change`, `ratio`, `metric`, `output`, `setting`, `log`), `name`, `part`, `run`, `other` (the run it is
  compared with), `model` and `value`. `found` is `here`, `elsewhere` for a run the text does not name, `aside` or `nowhere`.
  `aside` is a result found only where one that was made up could be found as well: among the settings, printed in a log, or
  in a file with so many numbers that more than a fifth of the figures around it are there too. One that is nowhere may have
  `nearest`, the result that comes closest. A setting, a ratio and a bare fraction are listed only when they are found.
- `unread` counts what was not read, where a figure may still be: `runs` of which only the sums were read, or nothing (those
  the text names, or any when it names none), `files` of theirs, also those read in part, `comparisons` of them, and
  `others`, the runs it does not name.
- `problems` lists the named runs that cannot stand for their results: `unknown`, `unreadable`, `going`, `not_completed`,
  `samples_changed` or `inputs_changed`. `experiments` gives each run's experiment and its title.
- The assistant (`research_read` with `what: "claims"`) is sent the figures that are not `here` first, and the others with
  less, so that the answer reaches every model whole; `foundNotShown` counts those there was no room for.

## A run's life

```
starting → running ⇄ paused
              │         │
              ├─────────┴──→ stopping → stopped
              ├────────────────→ completed | failed | protocol_error
              └────────────────→ interrupted
```

- The run is saved as `starting` before its process exists. A start carries a `clientId`; repeating it returns the same
  run and starts nothing.
- A version runs as it was frozen, whatever the project has become since. The project is compared with the version's
  fingerprint just before the run starts; when it has moved on, the run says `projectChanged: true`. What the version
  keeps only by its hash has to be as it was, or nothing starts and a 409 names it: declared files that are neither in
  its commit nor saved with it, uncommitted files too large to save, another repository inside the project (its commit,
  and the files in it that git knows of or the version named; what was added to it since is no difference), and local
  weights that the version does not have itself. One that is gone is named with "(not there)". The run then gets its own snapshot
  (see "Run evidence"), and the command runs there, not in the project folder. A file of the snapshot that differs from
  the version refuses the run (`failed`, `refused: true`). When the run ends, the snapshot is checked again, and a file
  replaced during the run is recorded on it as `inputsChanged`.
- A chat's own copy of the project has only what git has: not the data, weights and environments that git ignores. Those are
  read in the project itself, when a version is frozen or started from the copy, and so are its submodules, which git does
  not fetch for a copy, and declared data that was never committed. A folder of these that the copy has of its own is taken
  as it is: what the chat left out of there is not looked for in the project. In a project that is a folder of a larger
  repository the chat works in that folder of its copy.
- A version's commit is named in the repository (`refs/workbench/versions/<version>`), so that git keeps it when no branch
  has it any more, as after an amended commit or a discarded task. The name is not pushed by an ordinary `git push`, and
  it stays when the experiment goes to the trash; `git update-ref -d` takes it away.
- A start goes on when whoever asked for it has gone: a chat that was stopped, or a closed window. A stop asked for while
  a run is `starting` ends it as `stopped`, before its process exists where that is still possible.
- The process is identified by its process id, its start time and a token in its environment. After the runtime
  restarts, a run left `starting` or `running` becomes `interrupted`, and one left `stopping` is `stopped`. Its process
  group is ended only if the process is confirmed to be the same one; otherwise the run says it could not be confirmed.
- `POST .../runs/{run}/pause` holds a local `running` run's whole process group where it is (SIGSTOP), and
  `POST .../continue` lets it go on (SIGCONT). A paused run is still going: it keeps its memory and devices, its record
  says `pausedAt`, and continuing adds the pause to `pausedSeconds`. Pausing twice or continuing a running run changes
  nothing; pausing an ended run, or continuing one that is not paused, gets 409. A paused run can be stopped, and a restart
  of the runtime ends it as `interrupted`, as it does a running one. Remote runs cannot be paused (501).
- An interrupted run keeps its complete samples. It cannot go on as the same run, but it can be resumed:
  `POST .../runs/{run}/resume` with a `clientId` (repeating it returns the same run), optional `checkpoint` and `step`,
  starts a new run of the same version from a local run that is `stopped`, `interrupted` or `failed`; any other status
  gets 409. The version's inputs are checked as for any start. The new run records `resumes` and `carried` (also in its
  evidence as `observed.resume`, with the hash of what came along):
  - an evaluation's whole sample lines are copied into the new run's `samples.jsonl` before its program starts, and the
    program is expected to skip their identities;
  - a training run's program gets `WORKBENCH_RESUME_FROM`: the `checkpoint` given (a path in the resumed run's folder or the
    project, 400 otherwise), or the last `{"kind": "checkpoint"}` entry of the resumed run's `artifacts.jsonl` that is still
    there. With the checkpoint's `step` known, the metric lines up to it are copied into the new run's `metrics.jsonl`.
  - `WORKBENCH_RESUME_RUN` and `WORKBENCH_RESUME_DIRECTORY` name the resumed run and its folder, which the sandbox lets the
    program read, with the checkpoint. Whether the program skipped and restored anything is for its `resume` report to say.
- Ending a run seals it: the hash of `samples.jsonl` is recorded, and later writes to the file do not count. Reading a
  run, the list of runs, a run's samples or its summary checks the seal again: `sealIntact: false` means the samples
  changed after the run ended, and they no longer stand for its results. The summary still gives the figures the
  changed file adds up to, beside the flag; a paired comparison refuses such a run.
- `GET .../runs/{id}/output` lists the files the program wrote to `WORKBENCH_RUN_OUTPUT` (its `written/` folder), and
  with `path` answers one file's text up to 256 KiB (`binary: true` and no text for a file with NUL bytes). A path that
  leads out of the folder, or through a link, is refused with 403. Nothing in the folder is run. With `as=document` the
  answer is the whole file, base64, up to 32 MiB, with its `mime`; `GET .../data/preview?run=` pages through the rows
  of a table the run wrote. The files that were there when the run ended are named in its evidence (`outputs.written`,
  500 at most with their sizes, those above 1 MiB before the others). One that is not on this computer is listed with
  `here: false`: it stayed on the run's host, from where it is brought when its text is asked for (up to 16 MiB), or it
  did not come along with a project's records.
- A run's records and files are read through no link, during the run and after it: its program may write in the run's
  folder, and could otherwise have the app read out what its sandbox hides from it. A link in place of a record is taken
  away when the run ends, with a warning on the run; one in place of `written/` stays and is not followed.
- A run's end that cannot be saved, as on a full disk, is tried again until it can. Removing a project ends its runs,
  those on hosts too.
- A running run holds its worktree: discarding it, or the chat that owns it, gets 409.
- Merging or keeping a chat's branch moves into the project the files that git ignores and a version was frozen on,
  when the project has none by that name (`broughtData` in the answer). When it has another there, the merge gets 409
  and names it.
- Process identity is implemented for macOS, Linux and Windows. On Windows the command is given to `cmd` as written,
  the run has no sandbox, and pausing answers 409.

### The queue

The runtime keeps a queue of runs and works through it, whatever the window shows. It is in the app's data folder
(`run-queue.json`), never in the project, so a queue cannot come with someone's files.

`POST .../research/queue` takes `version` with optional `seeds` (whole numbers from 0 to 4294967295), or `versions` (64 jobs
at most), and `minutes` (each run's limit, 1..10080, 60 by default), `parallel` (1..16), `devices` (one GPU of this computer
for each job at once, passed as `CUDA_VISIBLE_DEVICES`), `retry`, `keepGoing`, `title`, and `place`: `local`, `ssh` or `slurm`
(with `slurm` as for a remote start). `target`, when given, has to be the remote host the project has now, or the answer is
409; a job is not sent to another host than the one its batch was queued for. A seed makes a version of the same experiment
with that seed first and `parentVersionId`, from what the version holds and not from the project, and one made before is
used again. The answer is the batch: `jobs` (`versionId`, `label`, `status`, `runs`, `reason`), `standing` (`going`, `paused`,
`completed`, `incomplete`) and `said`. `GET .../research/queue` lists the project's batches, and `POST
.../research/queue/{batch}/{action}` pauses, continues, stops or forgets one. A stopped batch (`stopped: true`) goes on
until what it had running has ended, and can be forgotten before that, as when its host is gone.

- Batches for the same machine take turns, in the order they were queued; a paused one lets the next go, and has its
  turn again once the other's running jobs are done. On this computer, a run started by hand takes the place of a job.
  It does from when its data is looked through.
- A job is `completed` when its run is, sealed and with unchanged inputs. Any other end lets go of the jobs still waiting
  (`skipped`), unless `keepGoing`. With `retry`, a run that failed before it wrote a sample is started once more.
- On this computer the runtime stops a run past its limit, without counting time it was paused or the computer slept; a
  host keeps the limit of its own. A job whose run was interrupted because the app closed is resumed when it opens. When
  that run ends as `protocol_error` with samples carried over, its program did not skip them: the job is run once more from
  the start, and so each time the app closes after that. A stopped batch is not taken up again.
- Its runs carry `batch`, and `device` when they were given one. When a batch ends, a `batch` note of it goes into the
  project's records.

### Notices and reports

`GET /notices?after=` answers with what ended or needs the person, oldest first, the last 200 kept across restarts:
`kind` (`run_ended`, `queue_ended`, `turn_ended`, `turn_waiting`), `status`, `title`, and the project, run, experiment,
batch or chat it is about. `/events` sends each as a `notice` event. A run the person or the assistant stopped gives
none, but one that its host stopped at its time limit does (`timed_out`), and so does one that the end of the app cut
short, when the app starts again. A batch's runs are told together, and those that compile a paper not at all. A
`turn_ended` with `goesOn` is of a chat that is not done: it goes on when the `runs` and `batches` it started have
ended. `GET /progress` answers with everything that is going on, in every project: `runs` with their newest reading,
`queue`, and `turns` with what each waits for (`waitingFor`: the action, and in `turnId` the turn that asks, which may
be a sub-agent's). A sub-agent's end is no news, but one that waits for the person gives a `turn_waiting`.

A chat hears how the runs and batches it started ended, as it hears from its tasks: the report starts a turn
(`fromRuns`) once the chat is free, unless the assistant was already told, by waiting for the run, reading it once it
had ended, or stopping it. What a sub-agent was told does not count. While others of its runs are going, a run that
completed waits to be told with the last of them; a failure is told at once. A run on a host that does not answer is
not waited for once it was asked to stop or is 10 minutes past its limit, nor is a queue that stands still for it, nor
a paused run. While a check of the chat's last turn is going, as by the project's verify command or a stop hook, a
report waits, so that it starts no turn beside the one that mends what the check found. A chat whose last turn the
person stopped hears with their next message instead. A task whose copy of the project was merged, kept or discarded
does not go on: the chat that started it hears of its runs and batches. Until its runs have ended a task is not done,
and it is reported once it is: before that `research_task_read` gives `waiting_for_runs` with what it `waitsFor`, and
`GET /threads/{id}/worktree` has it as `goesOn`. `GET .../research/tasks` lists the project's open tasks without asking
git: `task`, the last turn's `status`, `cutShort` when its answer was cut off, `checking` while what it did is checked
(`research_task_read` gives that as its status), `goesOn`, and in `waitingFor` how many steps wait for the person, a
sub-agent's too. After 12 such turns in a row the chat waits for the person. In a chat with `reportsWait` (`PATCH
/threads/{id}`), as one that a study conducts, reports start no turn and come with its next message.

## Run evidence

A local run starts from its own snapshot in Eisoptric Workbench's data folder (`run-snapshots/<run>`), never from the folder being
edited:

- Committed files come from git's objects for the version's commit (`git archive`, and one by one those its attributes
  leave out of archives), also when the project is a folder of a larger repository. Uncommitted files come from the
  copies saved at freezing (or are copied from the project and checked), and declared inputs are copied in,
  copy-on-write where the file system can. Every file is checked against the hash the version recorded. Nothing is
  written through a link: a commit that has a file under one of its own links is refused.
- On systems without copy-on-write, a data file over 1 GiB is linked instead and checked before and after the run.
- Top-level entries of the project that the version does not hold (except `.git` and `.workbench`) are linked and
  listed as uncontrolled, and so are other repositories inside it, with their commit and whether they have changes of
  their own (`changed`). Declaring a file of such a repository as an input checks that file and leaves the rest of it
  linked. A repository that is not as the version has it refuses the run, on a remote host as here. In git, an entry
  that came after the version was frozen, or that the version had deleted, is left out and named in `leftOut`: it was
  not there, and a module added since could stand in for a library the program imports. One is taken to have come later
  when git would commit something of it now, and ignores nothing in it but what programs leave behind (`__pycache__`,
  `.DS_Store`), now or by the version's own `.gitignore`. On a remote host nothing is left out, as the version cannot
  know what the host had.
- A link the version holds (committed, or saved as uncommitted) that leads out of the snapshot reads whatever is at its
  target, which the version never fixed. One that leads out by a relative path leads to the same place as in the
  project. It is listed as uncontrolled with its `target`, and, for a file, the target's hash when the run started; the
  inputs verdict is then `partial`, and a target that changed by the end makes it `changed`.
- The snapshot's files are read-only (one that can be run still can), and in the sandbox (below) so is the whole
  snapshot. Without the sandbox this is file permissions only: a program can still replace a file, which the check at
  the end records, and files it writes in its working folder are moved to `runs/<id>/written/` when it ends.
- The snapshot is removed when the run ends. A snapshot a process might still be using after a restart is checked and
  kept.

### Python and packages

Just before a run starts, the app asks the Python its command uses, in the run's own sandbox, which one it is and what it
has, and records it as `observed.python`: `asked` (how it was named), `by`, `executable`, `implementation`, `version`,
`packages` (every distribution by name and version), `from` (the commit of one installed from git, or `editable`) and
`sha256` over the version, packages and origins. `by` says how it was found: `command` (the command names it), `script`
(a program of an environment, such as `accelerate`), `uv` (the `.venv` that `uv run` uses) or `project` (the command names
none, so it is the project's Python, which the program may not have used). Only what leads to the interpreter is repeated
to ask (a `cd`, an `activate`, variables), never another command. Where a program chooses the environment (`conda run`,
`poetry run`, `uvx`), or a command before a bare `python` may have changed which one that is (`conda activate`, `module
load`, `eval`), none is asked, and `reason` says so: naming the environment's own Python in the command has it recorded. One
that does not answer in 20 seconds, or fails, is recorded with `reason` too, and stops nothing; a command with no Python has
`null`. A host's worker does the same there.

Packages are recorded, not frozen. A completed run whose Python or packages differ from those of the experiment's last
completed run gets a warning that names them, and a paired comparison answers with `environment` (`same`, `python`,
`packages`, `count`, `said`, or `null` when either run has none recorded, or only the project's Python, which may not be the
one that ran); neither changes whether two runs compare. The assistant is given the packages that most often move a score
and their `count`, and with `packages: true` all of them.

### Run sandbox

A run's program runs in the system sandbox, seatbelt (`sandbox-exec`) on macOS, bubblewrap on Linux and an
AppContainer on Windows, unless its version turns it off. An experiment's `sandbox` holds two switches, `isolated` and `network` (both `true` when left
out), and `envNames` lists the environment variables its program is given. Both are frozen into each version; a
version frozen before there was a `sandbox` gets the default.

In the sandbox the program:

- reads its snapshot, and cannot write it, new files included;
- writes its records (`WORKBENCH_RUN_SAMPLES` and the others, in `runs/<id>/`), `WORKBENCH_RUN_OUTPUT` (`runs/<id>/written/`),
  its own `TMPDIR`, and the shared caches (`~/.cache`, `~/.npm`, `~/.cargo/registry`, `~/Library/Caches` and the like).
  On macOS it may also write the system's shared temporary folders; on Linux `/tmp` is its own;
- on macOS, cannot write `run.json`, `evidence.json` or `resources.jsonl` (on a remote host, the job's `start.json`,
  `state.json`, `snapshot.json` and claims). On Linux it can: bubblewrap keeps a file read-only only until it is
  replaced by a rename, which is how Eisoptric Workbench saves every record. Its own run's records are the most it can change;
  other runs' records are hidden from it;
- cannot read the project's or worktree's own files, its `.git` and `.workbench` (other runs' records included), Eisoptric Workbench's
  data folders, or the credential folders (`~/.ssh`, `~/.aws`, `~/.azure`, `~/.gnupg`, `~/.kube`, `~/.docker`,
  `~/.config/gcloud`, `~/.config/gh`, `~/.netrc`, `~/.git-credentials`, `~/.npmrc`, `~/.pypirc`, `~/.codex`,
  `~/.claude`, `~/.kaggle`, `~/Library/Keychains`, and the Hugging Face token even inside the writable `~/.cache`).
  Names and sizes can still be looked up on macOS; contents and listings cannot;
- can read, not write, what the snapshot links to (uncontrolled top-level entries, large linked inputs) and the local
  model files the version names, such as a checkpoint another run wrote;
- gets the variables `envNames` lists and those that say where things are: `PATH`, `HOME`, `LANG`, `TZ`, `HF_HOME`,
  `TORCH_HOME`, the proxies, and the families `LC_`, `CUDA_`, `PYTHON`, `CONDA_`, `OMP_`, `XDG_`, `UV_` and similar,
  except any whose name contains `TOKEN`, `KEY`, `SECRET`, `PASSWORD`, `CREDENTIAL` or `AUTH`. No `WORKBENCH_` variable
  but the run's own;
- uses the network unless `sandbox.network` is `false`, which blocks every connection, to this computer included;
- uses this computer's GPUs. bubblewrap gives a program a `/dev` of its own, so on Linux the devices programs compute on
  are opened in it: NVIDIA's (`/dev/nvidia*` but the display's, `/dev/dxg` under WSL, Jetson's), `/dev/kfd` and the
  render nodes. The assistant's commands and the project's Python get them the same way in the command sandbox.

`observed.sandbox` in the evidence records what applied: `isolation` (`sandbox` or `read-only permissions`),
`mechanism`, `network` (`allowed`, `blocked`, `not restricted`), the folders written and hidden, on Linux the GPU `devices` opened, and the names (never the
values) of the variables passed, declared and missing. Before starting, Eisoptric Workbench checks once that the sandbox can start a
program at all. Where it cannot (Linux without bubblewrap, or with unprivileged user namespaces turned off), the run
goes ahead with read-only permissions and `unavailable` says why. With `isolated: false` the program inherits the
environment and can read and write anything the account can, and the evidence says so.

On macOS a sandboxed program cannot run setuid programs such as `/bin/ps`; Eisoptric Workbench records the process's identity
itself. An agent may make an experiment's sandbox stricter but not looser: turning it off, allowing the network or
adding a name to `envNames` is the person's, in Experiments.

`runs/<id>/evidence.json` (`GET .../research/runs/:run/evidence`, `research_read { what: "evidence" }`) keeps three
sources apart:

- `expected`: the version's command, commit, inputs, models and seeds.
- `observed`: what Eisoptric Workbench saw. That is the snapshot's files and their hashes with a manifest hash, how each input got
  there, what is uncontrolled, the seeds passed as `WORKBENCH_RUN_SEED` and `WORKBENCH_RUN_SEEDS`, and, after the run, what
  changed and what was written.
- `reported`: what the program wrote to `WORKBENCH_RUN_REPORT`, one JSON object per line with `kind` of `seed`, `model`,
  `config` or `resume`. What it did not report is `null` and is never filled in from `expected`.

Three verdicts: `execution` (the run's status), `inputs` (`verified`, `partial`, `changed`, `unverified`) and
`outputs` (`sealed`, `incomplete`, `changed`, `none`, or `pending` while the run is still going). A run from before
evidence was kept answers `recorded: false`.

A hash confirms which content a file had. It does not show that the program used that content, or that the scorer or
the conclusion is right.

A remote run sends the host what the version holds (commit, uncommitted files and declared inputs, each with its hash),
not the files themselves. The host's worker builds the snapshot in the job's folder from its own working tree and git,
checks every file, and only then runs the command there. A difference ends the job as `refused` before anything runs,
and the run is `failed` with `refused: true` and the files named. The snapshot's list (`snapshot.json`), the
program's report and what changed come back with the outputs, and the evidence says `executor: "ssh"`: the host
observed it, and Eisoptric Workbench here only received what the host recorded.

## Deleting an experiment

`DELETE .../research/experiments/:id?expectedRevision=N` moves the experiment, its versions, their runs (each run's
folder) and their labels to `.workbench/research/trash/<time>-<id>/`, with a `deleted.json` saying what moved, when, by
whom and how to put it back. Nothing is erased. It is refused while a run of it is going or waits in the queue, at a
revision other than the one given, and while another record (a finding, a counterexample, a saved set, an inspection
session, an analysis output, a question, hypothesis or model) names the experiment, a version or a run: the answer
names those records. Only experiments can be deleted. The assistant can delete an imported experiment through
`research_write` with `delete: true`; one frozen or run in the project is the person's to delete.

## Importing completed results

`POST .../research/imports/preview` reads a project file without creating records. `POST .../research/imports`
creates a new experiment, imported version and completed run; no question or hypothesis is required. Both take `path`,
optional `format` (`jsonl`, `json`, `csv`, `tsv`, `trainer`), `columns` mapping protocol names to source columns,
and `scoreColumns` listing the columns that are scores: numbers, or true and false. Existing JSONL `scores` and other metadata are preserved. CSV supports quoted
commas and newlines. Imports are bounded to 64 MiB and 100,000 rows; malformed rows, duplicate identities and invalid
scores reject the import before records are created. Source paths use the granted project and cannot escape it.

The preview includes the source SHA-256; passing it as `expectedSha256` rejects a changed file with 409. Provenance records
the source path, format, hash and size, and says that this is not a verified execution. Missing IDs become `row-N`, marked
as generated: positions do not establish identity across files. Unstated evaluation, weights and environment remain
unknown. An optional `modelId` names an existing project model; `evaluation` can explicitly declare known conditions.
Imported versions cannot be executed: set the experiment's command and freeze a new version to do that.

Trainer `log_history` is saved as `metrics.jsonl`, not as scored samples. `GET .../runs/{run}/metrics?cursor=0` pages up to
200 events using byte offsets. Each event has `schemaVersion: 1`, non-negative integer `step`, and finite numeric `values`.
The process environment now names `WORKBENCH_RUN_METRICS` and `WORKBENCH_RUN_ARTIFACTS` alongside `WORKBENCH_RUN_SAMPLES`; writing
samples remains the execution contract for evaluation runs. The UI reads metrics separately and plots their source steps.

### Persistent SSH jobs

`GET/PUT .../research/remote` reads or saves `host`, absolute remote `workdir`, and `program` (the worker: this version
of `workbench-server` on that host). `POST .../remote/check` checks the worker without starting compute.
Eisoptric Workbench invokes OpenSSH with no terminal, no agent forwarding, BatchMode and a connection deadline. It keeps host-key
verification and uses the user's SSH configuration; it neither stores SSH keys nor provisions or pays for a machine,
except as `research_compute` below rents one on GPUtw with the person's key and approval. A host may be written
`ssh://user@host:port` for a gateway with its own port.

Every request to the worker carries Eisoptric Workbench's version, and a worker of another version refuses it (409); a check also
compares the worker's version, so a worker from before versions were told is refused too. `POST .../remote/pair` asks
the host, in one SSH exchange, for `uname -s`, `uname -m`, its home folder and whether
`~/.workbench/worker/<version>/workbench-server` is there, then checks that worker. It answers `state` (`ready`, `missing`,
`wrong_version`, `broken`, `unsupported`), the host's `target` (`linux-x64`, `linux-arm64`, `macos-arm64`), the worker's
`path` and `source`, where an install would take it from. A ready worker becomes the target's `program`. The
assistant's `research_remote` with `action: "pair"` answers the same and saves nothing.

`POST .../remote/install`, the person's alone, installs that worker and pairs with it. When the host is the same kind
of system as this computer, the worker is this runtime's own program; otherwise it is the release's
`workbench-worker-<version>-<target>`, downloaded through the network log and used only if its SHA-256 is the one the
release workflow built into this runtime (`WORKBENCH_WORKER_SHA256`; a build without it reads the variable from its
environment, and `WORKBENCH_WORKER_DOWNLOAD` names a mirror, checked the same way). It is sent over the same SSH, written
beside its place and moved there whole, with mode 700 in the user's home and no administrator rights, then hashed on
the host; a different hash removes it and fails. A build with no hash for the host's target refuses to install.

`POST .../remote/runs` takes an executable `versionId`, `clientId`, `timeoutSeconds` (1..604800, default 3600), and
optional `resumeFrom`. The launch intent is stored before SSH. A detached Rust worker, started directly in its own
process group with its streams closed (not through nohup, so a host without it works the same), owns the command,
output streams, cancellation and wall-clock limit. Closing the desktop/runtime only detaches. When a job has ended, the
files of up to 1 MiB in its `written/` folder are brought here with its records, 64 MiB of them at most and for two
minutes at most; the others stay on the host, and one of up to 16 MiB is brought when it is asked for. It is refused
when its size is not what the run's evidence says. Restarting reconnects active remote runs this runtime started,
instead of interrupting them; it records those launches in its own data folder (`remote-launches.json`), never in the
project, and keeps the newest 2,000 of them after their runs have ended. Only that record says whether a host is
contacted for a run, where and by which program, also for a file of a run that has ended. A run whose remote record
came with the project is marked `interrupted` with `remoteError`, and its host is not contacted. Only the first
exchange carries the start; a worker without the job answers 410 and the run becomes `interrupted`, never resubmitted.
Worker errors keep their status, and 400, 403, 404, 410, 413 and 422 end the run with that message rather than being
retried. An error on this computer is none of them: while the project's folder is away, as with its disk, or the app
may not use it, the run is waited for. Removing a project asks the hosts to stop its runs, again and again until each
has answered, also after a restart. Retrying a client ID cannot submit another job. A run that is going while the app
is updated goes on, but the worker it was launched with refuses the new app. The run then says so in `remoteError`, and
comes in once the matching worker is there: saving a target, pairing and installing also name the worker for the
project's runs that are going on the same host in the same folder. An explicit stop persists a cancellation request
even while disconnected; only the worker's acknowledgement ends it, except for a run that the host's worker refused to
start, which ends at once. Asked to stop once more while its host does not answer, a run ends here as `interrupted`
with `remoteConnection: "ended"`, and the host is asked in the background until a day after the run's limit. A stale
heartbeat is unresponsive, not proof the computation stopped. A dead remote machine/worker is not resubmitted.

Code and data are not uploaded. The worker rebuilds the version from the host's working tree and git and checks every
file against the version's hashes before the command runs (see the run's evidence above); it records the working
directory and the commit it observed, and lists what the version does not name as uncontrolled. `resumeFrom` is passed
as `WORKBENCH_RESUME_FROM`, and only that: the resumed run's folder is not on the host, so `WORKBENCH_RESUME_RUN` and
`WORKBENCH_RESUME_DIRECTORY` are not set there. The user's framework must restore weights, optimizer, scheduler and RNG
state. A resumed attempt is a new run. The wall-clock limit stops the process group; it is not a guarantee about a provider's GPU bill.

The first exchange starts the job; while it runs, one SSH connection stays open and the worker streams a message
whenever an output grew or the state changed, else one every 5 seconds, each carrying up to 1 MiB past what
is already here, of all the outputs together; 20 seconds without a message, or the connection ending, counts as
disconnected, and a second later (up to 15 when that has failed many times) one bounded exchange catches up from the bytes
already here and the connection is opened again. A stop requested
meanwhile goes down the open connection. Logs, metrics and resource readings may grow to 1 GiB each; samples, the
report, the snapshot and the artifact list to 64 MiB. Completion waits for every chunk and verifies the remote hashes. A
program may write a record anew instead of adding to it: records whose hashes differ at the end are fetched once more from
their beginning, and if they differ again the run fails.
Once its outputs are here, a remote run is checked as a local one is: `samplesPerModel`, the warnings, and `analysisCheck`,
which recomputes a planned estimate from the sealed samples (`recomputed`, as the program's own figure stays on the host).
A transfer failure keeps the run pending/disconnected, with a warning that computation may continue. Large weights remain external artifacts. Neither source nor outputs may
escape the configured job's state directory through symlinks. The worker's state lives under the remote project's
`.workbench/remote-jobs/<run>` and does not load Eisoptric Workbench settings or credentials or expose an HTTP server.

An experiment can explicitly set `kind: "training"` before freezing. Local and remote training runs can complete with
valid metrics alone; evaluation runs still require scored samples. Malformed metrics are protocol errors. The detached
worker is POSIX-only.

## Samples: JSONL version 1

One JSON object per line, in UTF-8, written to the path in `WORKBENCH_RUN_SAMPLES`. The process also gets `WORKBENCH_RUN_ID`,
`WORKBENCH_RUN_TOKEN`, `WORKBENCH_RUN_VERSION` and `WORKBENCH_RUN_DIRECTORY`.

```json
{"schemaVersion":1,"sampleId":"sample-0412","trial":0,"modelId":"model-1","input":"...","output":"...","scores":{"name-logit":0.42},"error":null}
```

- `sampleId` is required and stable across runs. It identifies the same input wherever it is compared.
- `trial` defaults to 0. `sampleId`, `trial` and `modelId` together must be unique within a run.
- `scores` is an object of numbers, strings or booleans, by scorer name.
- `error` is null, or `{"kind":"infrastructure"|"model"|"scorer","message":"..."}`. Infrastructure errors are counted
  apart and are not model failures.
- `scorerLabel`, optional, is the scorer's verdict in the words a person would label it with. Agreement with a person's
  labels counts only samples that have it, in the same run, so with the same version of the scorer.
- An experiment's optional `labelAliases` explicitly maps a person's words to the scorer's, for example
  `{"Wrong name":"Wrong"}`. Comparisons trim whitespace and ignore case; Eisoptric Workbench does not guess that differently
  worded labels mean the same thing. Editing the map updates review comparisons for that experiment, including
  earlier labels, without changing the saved labels or scores. The labels response adds `agreesWithScorer` to each
  entry: true, false, or null when no matching sample with a scorer word was found.
- A label with `rater` (a short plain name) goes in that rater's own set in the labels file (`raters.<name>`), beside
  the adjudicated labels, and the response lists `raters` with how many each did. `GET .../runs/{id}/labels/agreement`
  measures them: Cohen's kappa for each pair of raters on the samples both labelled, Fleiss' kappa over the samples
  every rater labelled, and each rater's (and the adjudicated labels') agreement and kappa against the scorer's word,
  all through the experiment's aliases. It changes nothing.
- `GET .../runs/{id}/samples` accepts `only=all|disputed|errors` before paging, so a dispute anywhere in the run is
  reachable, including beyond 5,000 lines. `cursor` and `next` remain absolute byte positions in the samples file.
  Disputed filtering and agreement use the same Rust rule and experiment vocabulary; error filtering uses `error`.
- `expected`, optional, is what the scorer compared the output with: the right name, the reference answer. It is shown
  with the sample and never used by the runtime.
- `alternative`, optional, is the word `expected` is scored against, for a scorer that compares two: the other name. A
  layer sweep then reports the logit margin of `expected` over it. Only each word's first token is compared.
- `usage`, optional, is what the sample cost as the program measured it: `inputTokens`, `outputTokens`, and
  `deviceMemoryBytes`, the device memory the program held when it wrote the line (`torch.cuda.max_memory_allocated()`,
  `torch.mps.current_allocated_memory()`). The summary adds the tokens up per model and keeps the highest memory, and
  the resource readings carry the running totals, so a token rate can be read while the run lives. Only the program
  knows these; the runtime never estimates them.
- Standard output and standard error are only logs.

While the process runs, a final line without a newline is treated as not written yet. Once it has ended:

| What is in the file | Status |
|---|---|
| Valid lines, exit code 0 | `completed` |
| Valid lines, exit code not 0 | `failed`, samples kept |
| A bad line, a repeated identity, or a final partial line, exit code 0 | `protocol_error`, with the line number; the raw file is kept and the valid lines stay readable |
| The same, exit code not 0 | `failed`, with the problems recorded |
| No valid line, exit code 0 | `protocol_error` |

When a run ends, here or on a host, `samplesPerModel` records the most samples any one model got, and `warnings` holds
what the runtime noticed: a count unlike that of the last completed run of the same experiment whose version compares as
the same evaluation, since a stated evaluation can go stale while the program changes, and packages unlike those of the
experiment's last completed run (see "Python and packages"). Only completed runs compare: a run that failed or was
stopped neither gets a warning nor is compared with. A warning changes nothing else.

A run that writes new untracked files into the project makes the next run's content differ, so the next run is a new
version. Write outputs to `WORKBENCH_RUN_DIRECTORY`, or to a folder git ignores.

Model output is data. It is shown as plain text and is never put in a system prompt.

## Looking inside

A model's activations on one sample, and one layer patched in from another model, are computed by a helper the runtime
runs with the Python the experiment's command starts with (`.venv/bin/python probe.py`), so the model loads in the
environment that ran the experiment; a command that starts with anything else is refused with 422. The helper needs
`torch` and `transformers`, loads weights in float32, and is run in the version's working folder.

- `POST /projects/{id}/research/runs/{run}/activations` with `{"sampleId","modelId"?}` answers with
  `{"sampleId","modelId","measure","tokens":[...],"layers":[{"layer":0,"values":[...]}],"top","patched":null}`: one
  value per token at each layer, read from the residual stream leaving that layer (layer 0 is the embedding). With an
  `expected` on the sample line it is the log-probability of `expected`'s first token read through the final norm and
  the unembedding; without one it is the residual stream's norm. `top` is the token the model ends on. The model is the
  one the sample line names unless `modelId` says otherwise; its weights are as the version pinned them, else as the
  project's model record says. With `save`, a project path (`.npz` is added when missing, and Eisoptric Workbench's records and
  git's folder are refused), the helper also writes every layer's raw residual stream there, `layer_<n>` arrays of
  tokens × hidden with `tokens` (and `patched_layer_<n>` for a patch), and the answer's `saved` gives the path, hash and
  size, so a run can declare the file as data. A reading with `save` is its own saved result. The path must be new
  (409 when a file is there: a reading never replaces one) and not locked for agents (403 for a frozen version's
  data or scorer input, or a path the policy names), as a file tool's write would be.
- `POST /projects/{id}/research/interventions` with `{"runId","sampleId","sourceModelId","targetModelId","layer"}`
  runs the source model on the same input, replaces the residual stream leaving `layer` of the target with the source's,
  and answers in the same shape with `patched: {"layer","sourceModelId","layers","top"}`. Everything up to that layer is
  then the source's, everything after it the target's.
- `POST /projects/{id}/research/runs/{run}/inspections` looks at prompts of the person's own, with the run's Python and weights,
  and saves the answer as `inside/inspect-*.json`; the same request again is answered from there. With `{"action":"compare",
  "modelId","otherModelId","input","expected"?}` it answers with `measure`, `tokens`, `layers`, `otherLayers`, `top` and `otherTop`, and
  refuses models that split the prompt into different tokens. With `{"action":"prompts","modelId","clean","corrupted","expected",
  "alternative","layers"?}` it restores each layer and position of the corrupted prompt from the clean one, and answers with
  `recovery`, the share of the margin between the prompts brought back, 0 none and 1 all, and `control`, the same for a random vector
  of the size of the difference at that place. It refuses prompts of different token counts, more than 64 tokens, and prompts with the same margin. These prompts are not samples: an answer is one case, not a measurement.
  With `{"action":"features","modelId","prompt","layer", "saeRelease","saeId" or "saePath", "expected"?,"alternative"?,"ablate"?}` it
  runs the residual stream leaving `layer` through a sparse autoencoder with `sae_lens`, and answers with `tokens`, `top`, `sae`
  (`release`, `id`, `path`, `hookName`, `width`, `trainedOn`, `startTokenAdded`, `centered`), `reconstruction` (`varianceExplained`,
  `relativeError`, `meanActiveFeatures`, `tokensLeftOut`) and `features`, up to 8 per token as `{"feature","activation"}`, by id with no
  names. A local `saePath` is relative to the experiment's folder, and a change to its files makes it a new question. Special tokens are
  not read and are left as they were. With both words it adds `margins` (`plain`, `spliced`, `spliceChange`, what splicing the unmodified
  reconstruction in did), and with `ablate`, a feature's id, it adds `ablation` (`feature`, `activation`, `margin`, `change` from the spliced
  margin, and `control`, the same for a random feature firing within a factor of two, or else the closest, with `controlSeed`). A change is
  read only against both the control and `spliceChange`. A missing `sae_lens`, an SAE made for another hook point or width, a feature that
  does not fire, and a prompt of more than 64 tokens are refused with 422 and the reason, and nothing is saved. Features are not compared across models.
- `POST /projects/{id}/research/interventions/sweep` with `{"runId","sampleIds":[...],"sourceModelId",
  "targetModelId","layers"?}` does the patch at every layer (or the ones named) on up to 32 samples in one helper
  process, both models loaded once, and answers `{"sourceModelId","targetModelId","layers":[...],"samples":[{"sampleId",
  "expected","alternative","top","expectedLogProb","margin","byLayer":[{"layer","top","expectedLogProb","margin"}]}]}`:
  what the target ends on with each layer patched, the log-probability of the expected token there, and its logit margin
  over `alternative` (null when the line names none). Whether a layer "restores" a sample is for the reader: the runtime
  gives the numbers, not a verdict. The interface counts a margin above zero when every sample has one, since that is
  what a two-way scorer judges, and the top token otherwise, and says which.
- Block patches use the actual residual leaving the block, before final normalization. The final logit-lens reading
  uses the already normalized final hidden state without normalizing it again. Reading layer 0 is the embedding;
  intervention layer 0 is the output of the first block. A residual transplant replaces the whole prefix's state,
  not only that block's contribution, and cannot by itself locate a defect to that block.
- The answer includes `helperSha256` and is saved in the run's folder under `inside/`, named by the request and the
  helper's hash. The same request with the same helper is answered from there without running again. An updated
  helper computes a new result and keeps earlier results intact. `GET /projects/{id}/research/runs/{run}/inside` lists everything saved there, newest
  first, each with `kind` `reading` or `sweep`, and `current` true when this runtime's helper made it. An interface
  counts only current results as findings and says how many earlier ones are kept. `GET .../activations?sample=&model=` reads what was saved, or 404.
- A helper that fails answers 422 with the end of its error output. The runtime never interprets the values.

### Standalone inspection sessions and analysis artifacts

`POST .../research/inspection-sessions` takes `modelIds` (1..32) and optional `title`/`cwd`. It snapshots the project's
configured Python path, model sources/revisions, known lock hashes and last environment report in an immutable
`inspection_sessions/<id>.json`. It creates no experiment or scored run and starts no model. Its `.../{id}/actions`
accept the same compare/prompts/features actions as a run's inspections, with evidence in
`inspection_sessions/<id>/inside/`. A model absent from the snapshot is refused. Changing the interpreter or model
record later does not change a session. Floating weights, mutable local model contents and changes inside an installed
Python environment remain limitations. Session observations use `inspectionIds`, not fictitious run IDs.

`POST .../research/artifacts/register` takes a project `path`, `kind` (`figure`, `json`, `notebook`, `document`,
`reference`), optional `runId`/`inspectionId` and metadata. A snapshot saves at most 16 MiB in content-addressed
`artifact_data/<sha256>`; its immutable record retains the original path/hash/size. JSON and nbformat 4 notebooks are
validated; figures need a PNG/JPEG/WebP signature; a document is a PDF by its signature or UTF-8 text (`text/markdown`,
`text/x-tex` or `text/plain` by its name), and HTML or SVG offered as one is refused with 415. HTML and SVG are not
rendered. The content endpoint verifies the saved hash and reports when
the source changed or cannot be checked. Opening a notebook explicitly opens its original editable project file.

A reference copies no contents. A project file reference records its measured hash/size; an external https/s3/hf/ssh URI
has unverified contents and must not contain passwords, tokens, query strings or fragments. Nothing is downloaded merely
to register an external URI. Large activation stores and SAE weights can remain references with framework/hook metadata.

Programs may append ordinary JSON objects to `WORKBENCH_RUN_ARTIFACTS`, e.g.
`{"path":"figure.png","kind":"figure","metadata":{"framework":"TransformerLens"}}`. Paths are relative to
`WORKBENCH_RUN_DIRECTORY`. `POST .../artifacts/from-run` explicitly validates every entry before saving any; repeated
imports are idempotent. The manifest is bounded to 1 MiB/100 entries. For remote runs, explicitly importing a small
output fetches it in bounded SSH chunks and checks its hash; it cannot read outside the job or read worker control files.
Archived remote references are never automatically reconnected. The optional `scripts/research/analysis_artifacts.py`
example writes plain files/JSONL and needs no Eisoptric Workbench SDK. Existing Notebook cells and kernels are reused.

## The data experiments read

Routes under `/projects/{id}/research/data` read a project's data files for the Data screen and the assistant. They read
only inside the project's main folder (not a chat's worktree), and refuse with 403 a path that climbs out, a path through
a symbolic link even one that stays inside the project, and Eisoptric Workbench's records and git's folder. Nothing is written. What a
file's rows say is data: it is shown as plain text and counted, and it is never put in a system prompt. An answer that
carries rows has a `note` saying so.

- `GET .../data` lists every file named as a `data` input by an experiment or a version. A declared folder counts as its
  files, up to 2000 (`filesCapped`), except a Hugging Face dataset folder (one holding `dataset_dict.json`, `state.json` or
  `dataset_info.json`), which is one entry of `kind` `dataset`. Each of `items` has `path`, `kind`, `format`, `exists`,
  `problem` (why a path was refused; nothing else is said about it then), `size`, `modifiedAt`, `frozen` (the newest
  version that froze it: `versionId`, `number`, `experimentId`, `sha256`, `size`, `frozenAt`; a folder's `sha256` is
  of its files' paths and hashes), `frozenBy` (every such version), `changed` (differs from `frozen` now; null when never
  frozen), `experiments`, `runs`, `looksLikeTest`, `declaredSplits` and `testReads`. A file is hashed only when its size
  matches, and a hash is remembered by size and time, so the first list after a change can take a while.
- A run in `runs` read what its version froze, once its process had started: `id`, `versionId`, `experimentId`, `status`,
  `at`, `split` (its version's `evaluation.split`) and `testRead`. `testRead` is `declared` when that split says test,
  `name` when no split was stated and the file's name looks like a test split, `conflict` when another split was stated
  but the name looks like test, and null otherwise. `testReads` counts the runs where it is not null. This is how a person checks how often test
  data was touched, and it has limits: a name is not proof, only words in the file's name or the folder right above it count (`test`, `testing`, `testset`, `holdout`, `heldout`, `held-out`, so not `latest`),
  and only declared inputs are known, since a program can read a file it never declared.
- `GET .../data/preview?path=&cursor=&limit=&split=` answers a page of rows without holding the file in memory, from a
  `.jsonl` or `.ndjson`, a `.json` array, a `.csv` or a `.tsv` with a header: `items`, each `{"offset","row"}` or
  `{"offset","problem","raw"?}`, and `next`, the `cursor` of the next page or null. `limit` is 50 by default and 200
  at most, and a page also ends once it holds 4 MiB. A row longer than `maxRowBytes` (1 MiB) is left out and says so, a malformed line
  or a row with the wrong number of fields is shown as a problem, and neither stops the read. Quoted fields may hold line
  breaks; an unclosed quote stops counting at the row limit, so it cannot swallow the file. A cursor that is not the start of a row is 400, a
  `.json` file that is not an array 422, and any other kind of file 415.
- `GET .../data/profile?path=&split=` reads every row and answers `rows`, `malformed`, `tooLong`, `columnsCapped` and
  `columns`: for each `name`, `kind` (`number`, `text`, `other`, `mixed` or `empty`), `present`, `missing` (null, empty
  text, or a row without the column), `numbers`, `texts`, `others`, `distinct`, `distinctCapped`, `common` (the five most
  common values, each up to 200 characters) and `range` or `lengths`. A number written in a `.csv` or `.tsv` counts as a number; a JSON string does not.
  Memory is capped: 200 columns, and 1000 different values per column. Past that `distinct` is the least there are, and
  `common` counts only values seen before the limit. A profile is remembered until the file's size or time changes
  (`remembered`), so an edit that keeps both is not noticed.
- `GET .../data/overlap?left=&right=&columns=&leftSplit=&rightSplit=` finds **exact duplicates only**: rows identical
  by the hash of the canonical row (keys in order, missing fields left out, numbers and booleans as their text, so that a
  `.csv` compares with a `.jsonl`), or of the chosen `columns`, comma separated. It answers `left` and `right`, each
  with `path`, `split`, `rows`, `malformed`, `tooLong`, `withoutColumns` (rows with none of the chosen columns, not
  compared) and `inBoth`; `sharedDistinct`; `comparedBy`; and `capped`. Paraphrases, reformatted text and near duplicates
  are not found, so zero does not mean no leakage. The smaller file's hashes are kept, up to 4,000,000 different rows; past that `capped` is true and
  the counts are the least there are.
- Parquet (`.parquet`), Arrow (`.arrow`) and Hugging Face dataset folders are answered by a helper run with the project's
  Python, using `datasets` if it is there, in the project's folder without the folder on its import path, offline, in streaming mode for files. The helper's rows
  go through the same reading as any other file, and `cursor` and `next` count rows there. A folder with splits answers `splits`
  and `split`, and takes `split`; the first one is read otherwise. Without `datasets` the answer is 422 and says to install the Post-training kit on the Environment screen.
  With no Python set it is 422 too, and a helper that fails is 422 with the end of its error output.

## What a run costs

While a run lives the runtime samples its process group into `runs/{id}/resources.jsonl` as it starts, then after
0.25, 0.5 and 1 second, and every two seconds from there, one
object per line: `at`, `elapsedMs`, `cpuPercent` and `memoryBytes` (every process in the group, added up, from `ps`),
`processes`, `samplesBytes` and `samplesLines` (the samples file so far), `inputTokens` and `outputTokens` (the
`usage` of the lines so far, added up), `deviceMemoryBytes` (the last `usage.deviceMemoryBytes` a line gave, or null),
and `gpus` (each GPU's name, utilization and memory from `nvidia-smi`, or null where there is none). `GET /projects/{id}/research/runs/{run}/resources` answers
with `{"runId","status","system":{"cpus","platform"},"points":[...]}`, the newest 900 points. The readings are what
the system said; nothing is derived from them.

A remote run is sampled the same way on its host: the detached worker samples the job's process group into
`resources.jsonl` in the job's folder, stops before it writes the job's final state, and the file comes back with the
other outputs. The run records the host's `remoteSystem` (`cpus`, `platform`), and `system` in the answer is that, with
`host` naming the configured host.

The Workspace creates a file with `PUT .../research/source`, a new `path`, `content` and a null `expectedRevision`;
an existing file is a conflict. `POST .../research/source/rename` takes `path`, `newPath` and, for an open editor,
`expectedRevision`. A stale revision or existing destination gets 409. Only regular files move; links (including
directory aliases), paths outside the granted project, git metadata and research records are refused. File bytes and
permissions are preserved, including binary files. The UI carries tabs and unsaved drafts to the new name; imports and
experiment input references are not rewritten.

`GET .../research/source?path=` opens a PDF or an image (`.pdf`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`) as
`{"kind":"document","path","mime","size","revision","data"}`, its bytes in base64, up to 32 MiB, to be shown and never
edited. Any other file that is not text is still refused with 415.

Resource points also carry `samplesRewrites`, the number of times an already counted prefix was changed or truncated.
An unchanged file uses a metadata check; when it changes, the consumed prefix is verified by streaming SHA-256 before
adding new complete lines. A changed prefix restarts line/token counts from the current file and the interface warns
that the program violated the append protocol. Throughput starts again at that point. Verification can read a large
prefix, although only appended lines need JSON parsing in the normal case. Rewrites before a prefix was sampled,
or changes restored between readings, cannot be observed; this does not enforce append-only access to the file.

## The environment

`GET /projects/{id}/research/environment` is the project's Python: `python` (the interpreter the user set, or null),
`suggestedPython` (the one the newest experiment's command starts with, when none is set), `report` (what the
interpreter last said about itself), `checkedAt`, and `lockFiles`, the pinning files found at the project's root
(`uv.lock`, `poetry.lock`, `Pipfile.lock`, `requirements.txt`, `requirements.lock`, `pyproject.toml`,
`environment.yml`) with their `sha256` and `size`, looked up at the time of asking. `PUT` with `{"python"}` sets the
interpreter; empty forgets it. `POST .../environment/check` runs a script with the interpreter that reports its
version, platform, processor count, the versions of the packages research code leans on, the devices torch can
see (CUDA names, MPS), and `programs`: for git, uv, elan, lake, lean, tectonic, latexmk, pdflatex and pandoc, where
each is on the interpreter's PATH and the first line of its `--version`, or null, and keeps the report. No interpreter, one that cannot start, or one whose report cannot be read
answers 422 with what to do. Looking inside uses this interpreter when an experiment's command does not start with
one. The record lives in `.workbench/research/environment.json`, and the lock files are not changed by Eisoptric Workbench.

Every program Eisoptric Workbench starts for a project's research (the interpreter for the check, a notebook's kernel, looking
inside a model, reading data through the helper, the language server and its import-path probe, and the environment
jobs below) runs in the project's command sandbox: it writes only to the project, the temporary folders and the
caches (an environment job also to uv's own Python folder), and reads neither Eisoptric Workbench's data folder (but Eisoptric Workbench's own
download of uv) nor the credential folders. The interpreter is named in the project's own files, and any interpreter
runs its environment's `.pth` files as it starts, so the sandbox is what keeps a cloned project's environment from
Eisoptric Workbench's token and keys. Where the system has no sandbox (Linux without bubblewrap, Windows before its one-time setup), or the project's sandbox
is off, they run unconfined. The assistant's `research_environment_action` with `action: "set"` asks first in the
default approval mode, and a package name may not start with a dot (`.` would build the project's own `setup.py`).

### The managed environment

Eisoptric Workbench can make a Python environment in the project, at `.venv`, with `uv` when this computer has it and `python3 -m
venv` otherwise, and fill it with kits of packages. uv is Eisoptric Workbench's own download when there is one, else the one on
PATH: `GET /programs/uv` says which, and `POST /programs/uv/install` downloads the pinned release archive and checks it
against its sha512, as for Claude Code and Codex. The record carries `tools` (`uv` with `uvSource`, `workbench` or
`system`; `python3` as found on PATH; and `managed`: the path, its python, and whether it exists), `kits`, and `job`.

- Kits: `core` (torch, transformers, numpy: what Eisoptric Workbench's own helpers load models with, `bundled`, so it goes in
  with the environment unless declined), `interpretability` (transformer_lens, sae_lens, einops), `training` (trl,
  peft, datasets, accelerate), `analysis` (pandas, matplotlib), `notebooks` (jupyter, ipykernel). Each package carries
  the version the last check of the managed interpreter reported, or null.
- `POST .../environment/create` with `{"python"?: "3.12", "withCore"?: true}` makes the environment (a version needs
  uv) and installs the bundled kit, then sets the record's `python` to the managed one. With uv and no `python3` on
  PATH, the job first runs `uv python install` (the version asked for, else the newest stable), so a computer without
  Python gets one, in uv's own folder (`~/.local/share/uv/python`) and nowhere else (`UV_PYTHON_INSTALL_BIN` and
  `UV_PYTHON_INSTALL_REGISTRY` are 0 for every create job, so no link goes into `~/.local/bin` and nothing into the
  Windows registry), and the venv is made from that Python (`UV_MANAGED_PYTHON` is 1 for the job) rather than one uv
  finds elsewhere. The job's record carries these as `env`. `POST .../environment/install`
  with `{"kit"}`, `{"packages": [...]}` (plain names with an optional pin; nothing starting with `-`) or
  `{"sync": true}` (`uv sync` with a `uv.lock` or `pyproject.toml`, else pip against `requirements.lock` or
  `requirements.txt`) installs into it. Both answer with the record at once and run as a job.
- Both requests accept `timeoutSeconds`, an integer from 1 to 86400, default 1800. This is the wall-clock limit for
  the whole job, including all its commands. The Environment screen offers 1 to 1440 whole minutes, default 30.
  A deadline ends the entire process group, forcibly after the grace period if needed, before the job slot is released.
  It preserves the log and records `status: "timed_out"`, `timeoutSeconds` and `error`, and never switches the project's
  interpreter to an environment whose creation timed out. The user can retry with a longer limit.
- A job runs the commands one after another in the project's folder, writes their output to
  `.workbench/research/environment-job.log`, and records itself in `environment-job.json`: `kind`, `commands`, `status`
  (`running`, `completed`, `failed`, `timed_out`, or `interrupted` when the runtime that started it is gone), `exitCode`,
  `startedAt`, `endedAt`. The record's `job` adds `logTail` and `logLines`. One job at a time per project (409).
  `POST .../environment/job/stop` ends the whole group, including children that ignore the initial stop signal;
  `.workbench/research` changes as it starts and ends.
- The installs are made by uv or pip, which reach the package index on their own, as uv's Python download reaches its
  release; Eisoptric Workbench's network log does not see them (the download of uv itself it does). On Windows the job runs
  through cmd.

## Notebooks

A notebook is a file of the project's, read and saved through `GET`/`PUT .../research/source` with the same revision
check as any other file. A `.ipynb` opens up to 8 MB rather than 2 MB. Running its cells is like using the terminal: it
records no run, is no research record and changes no version. To have results to compare, freeze an experiment.

`POST .../research/notebook/start` with `{"path"}` starts a kernel for that notebook, or answers with the one it has.
`POST .../notebook/run` with `{"path", "cells": [{"cell", "code"}]}` queues cells in order, starting a kernel when
there is none that can take them, so installing a missing package and running again is enough. `cell` is the client's
name for it and comes back in the events. `POST .../notebook/interrupt` and `.../notebook/restart` act on the kernel
and answer 409 when it has none. `POST .../notebook/stop` ends it and answers `{"stopped"}`; with `"closed": true` it
says that the person closed the notebook, and what follows is below. `GET .../notebook?path=` is its state: `kernel`
(an id, or null), `state` (`none`, `starting`, `idle`, `busy`, `restarting`, `stopping`, `stopped`, `dead`, `missing`,
`failed`), `python`, `message`, `missing` (the packages), `running`, `runningFrom` (the number of the event the running
cell began with, to follow it from there), `queued` and `seq`, the number the next event will have. The answer also has
`ran`: for each cell that ran in this kernel, by its name, the event its last run began with (`from`) and whether the
assistant asked for it (`by`). The change stream names `kernels` when a kernel starts.

`GET .../notebook/events?path=&kernel=&after=` is a server-sent stream of `notebook` events, from `after` or else from now,
that ends with the kernel. It answers 404 when that kernel is gone. Each event has `type` and `seq`: `state` (the fields
above), `started`, `output` (`output` as a notebook stores it), `clear` (`wait`), `finished` (`status`, `count`), `ended`.
The four about a cell name it as `cell` and its run as `run`, a number: a cell may be asked for again while an earlier run
of it goes on. For the assistant's runs they also say `by: "assistant"`. `started` has the `code`, which need not be what
the cell has. `status` is `ok`, `error`, `aborted` (let go by a restart, a stop or the helper's end),
`skipped` (it waited behind a cell that did not finish) or `dead` (the kernel died under it). 16 MB of events are kept for a
client reconnecting; one that was away longer first hears `gap`, without a `seq`.

One run of one cell keeps 2 MB of output as stored JSON. Text keeps its start; an image or table past the limit is left out.
Either way, one `display_data` output with `metadata.workbench.truncated` says so, which is valid in the notebook when saved.
The cell itself goes on. The interface shows output only as text and PNG images: HTML, SVG and the like appear in their
text form, and output is never read as instructions.

The assistant runs cells with `research_notebook`, in the notebook of the folder its chat works in. A cell goes by its
id, or by `cell-1` and on where it has none; without `code` it runs what the file has for it, and without `cells` every
code cell runs in order. The answer waits for the cells, up to `seconds` (120, at most 600), and has each one's
`status`, `count` and `output` as text (6,000 characters in all, what failed first, a long output cut in its middle),
`ended`, and the newest PNG as `image` for a model that takes pictures. A notebook that says it is written in another
language than Python is not run (409), and keeps its outputs. The runtime saves the outputs in the file as Jupyter
does, once the cells have ended, for each cell whose source there is the code that ran; the rest of the file keeps its
bytes, and a locked file is left alone. They go into the notebook that ran, whatever its chat works on by then, and
under its new name if it was renamed. That is a change of the turn's like any other, listed and reverted with the rest,
unless somebody else changed the file since the turn did: then it stays marked as `modifiedSince`, as reverting the
turn would lose what they wrote, and the interface asks before it does. `note` says what became of them.

A client that has the notebook open shows them beside what is being edited and does not save them itself. When the person
saves over a newer file, or comes back to a notebook that changed while its tab was left, the interface puts both sides'
changes together cell by cell: a new source goes before outputs, of two outputs the newer stay, and a cell that one side
deleted stays deleted when the other only ran it. It asks when both gave one cell a new source, when the file has a new
source for a cell the person deleted, and, where cells have no ids to know them by, when some came or went or the file
changed one that the person had moved. A cell never shows the output of one run after another's. The outputs of the
person's own runs stay with the client that asked for them.

`research_read` with `what: "notebook"` answers with the kernel's state and what each cell last gave. When the code that
ran is not what the file has for the cell, as when the person ran it without saving, `ran` has its start and `note` says so.

The kernel runs with the project's Python, in the notebook's folder, with `WORKBENCH_*` removed from its environment. In a
chat's own copy of the project it is still the project's Python, and the sandbox lets the kernel write to that copy only. A
helper in that Python holds it with `jupyter_client`, and asks for `ipykernel_launcher` directly rather than by kernel
name, as a `python3` kernel spec in the person's own Jupyter folder could start another Python. Without `jupyter_client`
or `ipykernel` the state is `missing` and `message` points at the Notebooks kit under Environment; no Python, or one that
cannot start, answers 422. The notebook still opens, edits and saves. `input()` is refused, as in the terminal.

A kernel ends when its notebook's tab is closed after the person ran cells in it, once no cell is left there that the
assistant waits for and unless it is opened again before that; when its project is removed or loses access, the chat's
own copy of the project it runs in goes, or the runtime stops. The helper is asked, then signalled, then ended by
force. If the runtime dies, the helper's standard input closes and it ends the kernel, and a kernel whose helper was
killed ends by itself. A path that leads out of the project or into `.workbench` or `.git` answers 403, as for the
editor, and one that is not a `.ipynb` answers 400.

## What is enforced, and what is not

**Participation modes and locks are a workflow constraint, not a security boundary.** The HTTP API has one bearer token and
cannot tell the user from an agent that obtained it, and an agent with a shell can write any file the shell can.

| Backend | File tools | Anything else |
|---|---|---|
| API and local models | Refused before writing | A command is compared by hash afterwards |
| Claude Code | Refused through `can_use_tool` for the tools it asks about | Compared afterwards |
| Codex | Not possible per file: its sandbox is read-only or writable, so an Approve chat runs read-only | Compared afterwards; a task runs in a worktree |
| MCP tools | Eisoptric Workbench cannot tell what they write | Compared afterwards |

- A chat's mode is `manual`, `pair`, `delegate` or `delegate_auto` (`chatMode`, set with `PATCH /threads/{id}`), kept on the
  chat rather than in the project's records. It also decides how much the chat asks, in place of the agent's own approval
  setting: `delegate` asks before what is sensitive, and `delegate_auto` asks nothing. A chat with no mode goes by the agent's. `manual` makes every run of the chat read-only. `pair` makes a file tool, a command or any other
  call that changes something wait for the user even with approvals off, and an accepted file change is recorded with its
  content and the policy's revision. `delegate` and `delegate_auto` put no limit on what the chat changes, and the chat goes on in place, on the project itself unless it has a worktree. A task, started on the Tasks screen or with `research_task_start`, has its own worktree and keeps the mode it was started in. A chat with no mode is the agent's to change. A mode that changes while a call waits applies to that call.
- Locked for agents: what the policy names, and the `data` and `scorer` inputs of each experiment's newest version. The
  user can release a lock (`released` in the policy) when an agent asks to change such a file: it may then change it,
  and the next frozen version locks what it uses again and ends every release, so older versions keep their results.
- Changes are noticed by a file's size and time, so an edit that keeps both is not.
- No agent tool sets a verdict, a label, a chat's mode, an approval or a lock, or changes a frozen version, and file tools refuse `.workbench/research/`. An agent can make new versions and start runs: see below.
- A refused tool call is recorded as a confirmed violation. A hash that changed is recorded as `integrity_changed` with
  no claim about who changed it, since the user may have edited the file. A file changed and restored between checks
  is not detected.

## What is a tool, and what is the assistant's

A fixed tool is for what must be the same in every study, or what only the runtime can vouch for: the records and their
revisions, freezing and the snapshot, running in the sandbox and the evidence, sealing and comparing, labels and their
agreement, reading a model's layers with the experiment's own Python, importing and bundling. Those are Rust (or a
helper the runtime ships and hashes), tested in `contract/`, and the assistant cannot change them.

The science is the assistant's, as a program in the project: what the model is asked, how the answer is scored, how
training goes, which attacks are tried, which direction is added to which layer. A tool would fix one method where
methods change by the month, and would put the computation outside the version the evidence describes. So Eisoptric Workbench hands
out starting points instead, through `research_template`: a small SDK (`workbench_run.py`) that writes the records the way
the contract above reads them, and one template per kind of study the skills teach. A copy in the project is the
project's own file, frozen with each version, hashed in the evidence and read by the sandbox like any other input.

What the assistant gets back is also bounded, so a turn does not drown in a record: a log's last 8 KiB and 32 KiB of
an output file unless it asks for more, a run's evidence with the snapshot's file count rather than its list unless it
asks for the files, findings cut to 240 characters in `status`, and 50 samples at most at a time.

## What an agent does with the records

An agent with the built-in `research` server, which an agent has only when its list names it, has sixteen tools, on every backend. `docs/research-skills.md` lists the skills that teach them.

| Tool | Reads or writes | What it does |
|---|---|---|
| `research_skill` | Reads | Lists or reads a skill. A project's or user's skill of the same name comes first |
| `research_template` | Reads | Lists or reads a program to start from: `workbench_run`, the SDK an experiment imports to write samples, metrics, reports and checkpoints right, and one runnable template per kind of study (`eval_harness`, `red_team`, `trajectory`, `lean_check`, `probe_train`, `steering_sweep`, `train_loop`, `compile_paper`). The agent writes a copy into the project with its file tools; it is then the project's program |
| `research_read` | Reads | Status, records, runs, summaries, samples (50 at most at a time), logs, resources, training metrics, labels, comparisons by condition and sample by sample (`paired`, which saves nothing), which figures of a text the records hold (`claims`), events, the environment, the policy, saved readings, the SSH host and remote runs, inspection sessions, kept outputs, a notebook kernel's state and what its cells gave, previews of an import or a bundle, and the project's data: which files were read (`data_list`), what is in one (`data_profile`, `data_preview`), and what two share (`data_overlap`) |
| `research_papers` | Reads | Finds papers at arXiv, OpenAlex, Semantic Scholar or Crossref, with their abstracts and links, and says of each reference it is given whether it exists. Only the query or the reference leaves this computer |
| `research_wait` | Reads | Holds the turn until a run or a queue ends, for up to 600 seconds at a time, and ends with the turn |
| `research_write` | Writes | Makes questions, hypotheses, experiments, models, findings and counterexamples, changes them with `expectedRevision`, and deletes an imported experiment (`delete: true`) |
| `research_run` | Writes | Freezes an experiment from the chat's own folder, starts, pauses, resumes or stops a run, and queues versions or seeds |
| `research_environment_action` | Writes | Checks, makes, fills and chooses the project's Python |
| `research_inspect` | Writes | Activations, a patch, a sweep, two models on a prompt, two prompts on a model, and a prompt's sparse-autoencoder features, on a run or in an inspection session it opens |
| `research_evidence` | Writes | Imports results made elsewhere, exports and imports bundles, keeps analysis outputs, and saves a paired comparison's samples as a counterexample set |
| `research_remote` | Writes | Checks the SSH host the person configured, and starts a frozen version there. `install` puts the worker only on a machine `research_compute` rented and connected |
| `research_compute` | Writes | GPUtw's catalog and images; rents a machine (`create`, which asks the person in every mode, Agent's included, with an auto-stop timer of 0.25 to 24 hours); follows, connects, stops and deletes only the machines the app rented for the project, as `compute.json` in the records lists them. The person's GPUtw key is kept among the app's secrets, sent only to GPUtw's API and never returned |
| `research_notebook` | Writes | Runs a notebook's cells in its kernel and answers with what they gave, and starts, interrupts, restarts or stops the kernel |
| `research_task_start` | Writes | Starts a task: another agent on its own, in a separate worktree |
| `research_task_read` | Reads | Lists tasks, reports on one, or waits until one ends or needs the person, for up to 600 seconds at a time |
| `research_task_delete` | Writes | Deletes a task that has ended and whose worktree the person merged or discarded; its conversation goes, no code is lost |

- An Ask chat keeps the tools that read. An Approve chat waits for the user before those that write, even with approvals off.
- An agent may set a hypothesis's verdict and edit the hypothesis, write findings of any kind (`ai_suggestion` when it
  gives none) and change anyone's, and label samples with one of the experiment's label names
  (`research_write { collection: "labels" }`). Each is marked: `verdictBy`, a finding's `by` or `changedBy`, and a
  label's `by`, as `assistant`. What the person sets in the app is marked `person`; a finding with no `by` is theirs.
- An agent cannot change a verdict the person set, or relabel a sample the person labelled. A verdict other than
  `undecided` from before verdicts said who set them counts as the person's, as does a label without `by`.
- There is no tool for modes, the policy, lifting a lock, merging a task, loosening a run's sandbox, or the SSH host:
  the person configures the host, and an agent only checks it and starts runs there. The exception is a machine the
  agent rented with `research_compute`: connecting makes it the host, marked `provisioned`, and the agent may install
  the worker there. A host the person saves drops the mark.
- A task cannot start a task, and at most 4 of an agent's tasks in a project are going at once. A task starts in `delegate`, or `delegate_auto` if the chat that started it is. Only the person answers its approvals, and merges or discards it.
- A task reports back to the chat that started it. When its newest turn completes, fails, is stopped or waits for approval, the chat keeps the report (`taskReports`) and a turn starts there by itself (`automatic`, with `fromTasks`), carrying the report as context; a chat in the middle of a turn hears when that turn ends. Each report is passed on once, and the turn keeps the chat's mode.
- A start's `attempt` (default 1) makes its `clientId` with the turn and the version: repeating a call in a turn starts nothing, and a new attempt runs the version again.
- An answer over 60,000 characters is cut, and says to read less.
- A turn of an agent with these tools may take 400 tool steps, where others take 60. This applies to Eisoptric Workbench's own agent loop. Claude Code and Codex keep their own limits. No limit caps what a study spends on a paid model: a person or a skill's budget has to.
- A freeze that ends lifted locks changes `policy.json`, and is not recorded as an unexplained change.



## Studio

The existing collection endpoints handle `studio` with optimistic revisions. Its required fields are a
nonempty title, kind (`plan`, `paper`, `review`, `report` or `figure`) and nonempty textual content up
to 1 MiB. These records travel with a bundle. Reading or importing them grants no execution authority.
The local client's active scheduler and agent chat IDs are never restored from a research bundle.

An explicit POST to `/projects/{id}/research/literature/search` with `query` (up to 512 UTF-8 bytes)
and optional boolean `exact` performs a Crossref search or DOI lookup for an allowed project. The
fixed HTTPS destination refuses redirects. The runtime records the request in the network log and
bounds responses at 2 MB. A missing work returns an empty list. A network failure is an error.
Only titles, authors, venues, years and DOIs are returned. These are untrusted metadata. No header carries more than the
app's name: these services are not told of the runtime's traces.

Lookups are serialized per service, and arXiv is asked at most once in three seconds, as it wants. A 429, 502, 503 or 504 response can trigger up to four retries with increasing delays and per-process jitter. Numeric Retry-After values up to 30 seconds are honored. A longer or unrecognized value ends the lookup without a retry.

### Paired analysis and review

An optional frozen evaluation.analysis specifies the calculation. An example follows.

```json
{"method":"paired-mean-python-choices","unit":"pair","score":"delta","count":200,"seed":20261221,"resamples":10000,"quantiles":[0.025,0.975],"direction":"positive","stop":"fixed count"}
```

After freezing, changes to the specification require a new reason string inside analysis. Local runs with this method read up to 32 MiB of sealed samples, 2–100000 distinct pairs, 100–100000 resamples and at most 20 million draws. The generator matches Python Random with a nonnegative integer seed and choices with equal weights. Percentiles use linear interpolation at (B−1)p. A regular written/analysis.json of at most 64 KiB supplies the claim as {"delta":number,"ci":[low,high]}. The runtime compares with tolerance max(1e-15,1e-9 times the absolute recomputed value). The run field analysisCheck reports matched, mismatch, recomputed without a complete claim, or unchecked. Absent checks and invalid seals convey no verification. No imported command or statistical script is evaluated by this checker.

POST findings with analysisReview true, reviewer, text, one runIds entry and expectedSeal to append a review. Local sealed scores are hashed again before acceptance. Approvals concern numeric results only. Hypothesis judgments are independent. Agent judgments are attributed as suggestions.

POST bundles/rebuild under the project research route with versionId previews archived source paths, hashes, missing dependencies, command and token. Repeat with confirm equal to the token after review. It verifies saved objects and creates a separate directory and network-disabled local version. No process starts. The automatic path requires self-contained relative files, without a git checkout, external environment variables or model bindings. No permissions come from the archive.

A bundle carries what its runs wrote under `runs/<run id>/written/`: regular files of up to 1 MiB each and 24 MiB in all, after the records, which they never keep out. Only names that every system can have are taken. Files left out are counted for each run as an external entry of kind `run_outputs`, and the imported run's list still names them, with `here` false. A version of the app from before this refuses such a bundle, as it does not know the folder.

POST projects/example with a language (`en` or `zh-Hant`) opens the example study as a project of its own, `example-study` in the data folder, or opens it again. Its records come from a bundle made by `scripts/example-study.mjs` from real runs, so its versions and runs are archives like any imported ones.

Bundle exports default to external dependency references. An explicit includeLocks boolean opts into the root manifest allowlist described in [Studio](studio.md). Rebuild preview verifies hashes again. Starting an imported command always requires a separate local decision.

### Research cycle additions

POST literature/search also accepts source values crossref (default), openalex, semantic or arxiv, and answers with items: title, authors, year, venue and doi, with abstract, url, arxivId and citedBy when known. With exact the query is a DOI or an arXiv identifier: arXiv's own are asked of arXiv, others of Crossref and then of DataCite. Searches other than Crossref's request up to 40 records. arXiv's feed is read as text, never rendered, and links are made from identifiers rather than taken from an answer. Queries use fixed origins, no redirects, bounded responses and the network log. On arXiv every word has to appear, unless AND, OR, ANDNOT and brackets say otherwise. research_papers gives the assistant the same searches, with `since` (a year, which the service itself is asked for) and with authors and abstracts shortened to fit one answer.

It also checks up to 20 references at a time. A DOI or an arXiv identifier is found in whatever way the reference is written. `exists` is true with the `paper`; false when no registry has the identifier; and null, with a `reason`, when a service could not say, or when no paper goes by a title at Crossref or arXiv, which proves nothing (`closest` has the nearest ones). A title also matches by its part before the colon. A DOI that neither Crossref nor DataCite has is asked of the DOI system itself (`doi.org`), as other agencies register some: then `exists` is true and the paper has only its link.

A remote start can include slurm with integer cpus (1–256), gpus (0–16), memoryGiB (1–4096), and a partition of at most 64 ASCII alphanumeric characters, dots, underscores or hyphens. Empty partition selects the cluster default. The client checks worker support first. A second compute-side claim guards duplicate starts. The worker passes scheduler options as arguments and never substitutes the experiment command into those options. The job requires the same absolute paths across nodes. A plain SSH submission leaves out slurm.

Structured decisions, procedures, replication comparisons, study branches, batch summaries and review replies use research-note/1 inside Studio plan or review entries. Optional parentVersionId identifies the frozen ancestor. Annotations and imported content do not grant execution permission.
