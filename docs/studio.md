# Research Studio

Open **Autopilot** in Overview or use the command palette to open a Studio tool. Work stays in the active project. The project needs file access.
The assistant uses the model connected in Settings. Figures, library notes, evidence export and
replay also work without a model.

For an empty project, the assistant's Python check can report a temporary system Python 3 version.
This probe runs inside the project sandbox, ignores Python startup customizations and leaves the
selected interpreter unchanged. It does not verify third-party packages. Choosing an interpreter
still asks for approval. A missing Python installation is reported explicitly.

## From a question to a report

1. Enter a question in **Autopilot**. Edit the steps, keeping the report last. Set minutes, the USD
   stop threshold (zero turns it off), and compute instructions. Choose whether to send the question
   to Crossref, use an already configured SSH worker or request independent reviews.
2. **Start in Auto** creates a new Auto chat. It may write files and run experiments. Each step gets
   a distinct turn. Expand turns to inspect tools, decisions and changes. Completion requires a
   successful turn with a written response ending in a separate `[STAGE_DONE]` line. The marker
   records the assistant's assertion; check the underlying evidence. If a step cannot finish, inspect
   the last turn, edit the remaining plan and resume. Pause waits for the current step. Stop requests
   cancellation of active assistant turns. Use Experiments or Remote runs to stop an experiment.
3. Two optional reviewers (six with extended review) use separate Ask chats. Each can use a configured agent with research tools and its own model. All default to the research assistant. They
   examine counterexamples and reproducibility in parallel before the last turn. Their reports are
   retained separately. Only the main chat is created with edit permissions.
4. **Deliverables** collects plans, reviews, reports, saved artifacts and findings. A report includes
   an evidence appendix scoped to the study thread, with separate manual scopes for a question or the whole project. Follow a finding to Samples, or choose a run to inspect evidence.
   Save a new revision of the report as a separate record, export Markdown, export a page that
   opens in any browser with the figures and the cited runs, or export a research
   bundle with its static HTML and Markdown inventory. Project sources and external files remain
   subject to the bundle's normal portability limits.

Keep the desktop running for the scheduler. The current plan and turn IDs are cached on this device.
A restarted desktop requires manual resumption. Already launched SSH jobs continue independently.
The scheduler checks recorded call costs and elapsed time between requests. Unpriced turns hold
the study when a positive threshold is set. In-flight calls, other tools, hardware and external
services can incur additional costs. Compute instructions are model guidance. Use provider limits
for hard spending caps. A run limit sent to the SSH worker applies to that job.

## Reading and publishing

- **Literature** searches a selected provider or parses pasted BibTeX or Zotero CSL JSON. Select a candidate,
  enter a unique key and save it. A DOI check compares registered metadata. Enter a local project PDF
  path, page and quote to compare extracted text after Unicode and whitespace normalization. Scans
  without a text layer need manual review. Record whether the passage supports the claim yourself.
  Compare a second paper or ask the assistant to draft a replication. Crossref opt-in in Autopilot
  supplies up to five candidates and looks up at most ten distinct DOIs from the final turn.
  This includes DOIs in newly registered, hash-verified local Markdown reports directly linked
  in that answer (up to five relative links, each at most 1 MiB). Studio skips changed originals,
  remote and ambiguous snapshots. It never follows embedded links. Only identifiers are sent for
  verification. A DOI absent from Crossref can still be registered elsewhere.
- **Figures** reads intact scored runs of up to 5,000 sample lines. Each sample ID contributes one
  average per model. Declared paired scores use their recorded percentile interval. Other independent-sample normal intervals are approximate and omit groups with one
  observation. Drag to mark a region or select a model, annotate it and change the style. The optional
  model receives a style request in an Ask chat. Save a recipe for reuse with its original run and
  version. SVG and JSON go into the project's exports folder. PNG and raster PDF use the web view's
  download handling at 600 dpi, 3.5 or 7 inches wide.
- **LaTeX** opens a relative ASCII project path or creates a new manuscript. Save and compile
  requires sh, Python 3 and a local TeX installation. The default engine is pdfLaTeX. XeLaTeX
  supports CJK documents with the required fonts and packages. Only compile trusted content.
  Each build freezes a network-disabled experiment using the bundled paper template with shell escape
  disabled. The PDF and main-file SyncTeX positions are saved as artifacts. Click a page to move to
  a nearby source line. The optional two-second auto-build also saves the source. Include external
  files in the project and use a custom experiment for a multi-pass bibliography or journal build.
- **Replay** steps through dated project records or a chat's ordered turns, file changes and tools.
  A chat's steps play at an adjustable interval. Real browser recordings, when available, have their
  own player. Replaying the records does not invoke the recorded tools. Only persisted events are
  available, so the timeline cannot reconstruct discarded intermediate states.

## Experiments and monitoring

**Ablations** accepts a simple literal command such as `python evaluate.py --dropout 0.1`.
Choose `--dropout`, values such as `0,0.2`, a numeric scorer and direction. The first row is the
original value. Check every command before starting. The scheduler freezes all branches first,
then runs them sequentially and compares each result to the control with paired samples. Set the
evaluation fields beforehand. Missing or incompatible evidence halts the sequence. Regressions
are kept as counterexample sets. No hypothesis is automatically accepted.

For **Remote runs**, pair the SSH worker in Environment first and ensure it has the source and
inputs. Select a frozen version to launch, monitor resources, connection, log and evidence or
request a stop. No keys are copied. A disconnected worker may still be running. The worker operates
on the remote checkout. Keep the desktop open for any subsequent steps in a series.

## Review a computational result

Chat works on project files. In Deliverables, open a registered Markdown document as a report copy. An automatic study scopes its evidence to its own chat. For a manual appendix select the question or explicitly choose the entire project. A literature-only plan has no experimental sample requirement. Seven completed turns alone do not establish a scientific conclusion.

1. In Experiments, open **Analysis plan** before freezing. Give each independent pair one unique sample ID and one numeric score equal to its difference. Specify the direction, fixed count, stop rule, resampling seed and number of draws. A subsequent change needs a reason. Previous versions remain readable. The stop rule documents the design and does not kill the process.
2. For the supported percentile method, use Python's seeded random.choices to redraw complete pairs in file order. Record the mean and both endpoints at full precision in analysis.json in the run output directory. The local runtime independently recomputes from sealed scores on completion. A score match does not check the sampling model, external citations, or whether code actually implemented the design.
3. Check the original claim next to the recomputed values. **Confirm recomputed estimate** creates an append-only finding with the reviewer name, version, run and sample hash. This is a local attribution supplied by the user, not an authenticated digital signature. Keep the original manuscript as historical evidence. Edit a report copy to revise its prose. The current check accompanies linked runs in the export.
4. In Samples, mark data quality and the relationship to the hypothesis separately. An annotation, including a valid counterexample, never deletes a row or changes the score.
5. Send the portable evidence bundle to a colleague. After import, open Experiments and choose **Preview local rebuild**. Inspect every source hash and the proposed command. Confirm restoration to a new directory to create a frozen local experiment. Check the interpreter and dependencies, then separately start the run. Compare the two sample files and check the interval. Imported commands are untrusted. Rebuilding does not grant network access or execute code.

A newly created assistant experiment inherits a network-disabled project command policy. An existing frozen version retains its recorded policy. Check the observed sandbox after execution. Untracked top-level Python bytecode caches are excluded from snapshots. To share a dependency manifest, inspect it for credentials and enable the dependency checkbox in the evidence export. Only declared regular files in the project root named requirements.lock, requirements.txt, poetry.lock or uv.lock with the original hash and at most 1 MiB are eligible. Changed or missing manifests remain external.

## Research cycle

1. **Literature.** A search sends only the typed query to the chosen public provider. Search results are metadata. Review the license before reuse. Save individual sources or add unmatched results as unread. Unkeyed public APIs may throttle or refuse requests. For offline work paste BibTeX or a Zotero CSL JSON array (first 500 items). Enter the dataset, method, metric, result, limitations, claim, page and quote for each work. Use comma-separated library keys for citation links.
2. **Research map.** Filter by key, dataset or claim. Select papers to draft an editable synthesis. Gap prompts refer only to this collection. Matching dataset and metric names alone do not establish a contradiction. Review the controls and population. A branch copies the design of a local frozen version into a fresh offline draft. It has its own question and hypothesis. Its files remain in the project. Use a separate Git worktree if files must diverge. Starting a fresh study opens its own chat. Protected sources still need explicit approval. Record negative results as decisions.
3. **Replication.** In Research map, specify the publication, page and table. Supply one line per reference cell, for example 'sl,delta,0.930'. Set an absolute tolerance in the same units. Compare with one intact completed run of at most 5,000 rows. Repeated IDs, absent numeric fields and failed samples cannot pass. Only supplied cells are checked. A matching table cannot establish that two source datasets are identical.
4. **Analysis lab.** Check exact overlap by rows or columns and record the result. An overlap can be intentional and no overlap does not exclude paraphrases. In Workspace, the optional Python overview cell prints shallow memory estimates, missing counts and a small pandas preview. Check for private values before sharing. Clean kernel and run all stops the current kernel and runs the notebook in order. Save reviewed code and define a dictionary named workbench_scores of finite numeric values. Preview conversion, declare the data files and freeze a separate plain Python experiment. Shell escapes and magics need manual conversion. Check paths, dependencies and the command before starting. One notebook run emits one summary sample, not multiple independent observations.
5. **Compute.** Choose a frozen version, then its seeds: up to 64 whole numbers, each run as a version of the same experiment made from what was frozen, with the version's own sandbox settings. A blank list runs the exact version once. Programs must apply WORKBENCH_RUN_SEED and report their use. A literal seed inside a script is not replaced. The runtime keeps the queue and works through it whatever the window shows, one batch at a time on each machine. Several jobs can go at once, each with a GPU of its own. Quitting the app interrupts the job running on this computer, and the queue takes it up again when the app opens. A program that skips the samples it already has goes on from them, and any other is run once more from the start. A job's limit counts the time it works, not the time the computer sleeps. The first job that does not complete ends its batch unless you let the others go on. A job that failed before writing a sample can be tried once more. You get one notification when a batch ends. Each job has a time limit. Cost estimates are advisory, in dollars per job-hour. Validate the actual billed usage with your provider. Review the target and command before launch.
6. **Slurm.** Use a matching SSH worker and a cluster that provides srun, one shared absolute project path and a shared worker executable. Choose a partition, CPUs, GPUs and memory. The login worker requests one allocation and the compute worker verifies the snapshot before the frozen command runs. Stopping asks the worker to cancel. Confirm cancellation with the scheduler if disconnected. A stopped or interrupted series never silently resubmits remaining jobs. Inspect every site's sandbox and GPU visibility before production use.
7. **Figures and LaTeX.** Save an intact chart recipe and restore it by version. Inspect the run's method and any mismatch warning. Export SVG plus a JSON sidecar containing command, input hashes, declared method and reported configuration. Review metadata before sharing. A saved figure can populate a numeric table in the TeX editor. Missing or stale evidence needs regeneration. Changes to the underlying result do not silently change existing manuscripts.
8. **Review.** **Check the figures**, over a report and under an answer of the assistant's, looks for each number in the project's records and says which run has it, which belong to a run the text does not name, and which are nowhere. No model takes part, and a number that is there may still be said of the wrong thing. **Get a second opinion** has a new read-only chat check what the answer says. Optional extended review adds four read-only model calls to the usual two, billed by the selected providers. Peer review anchors an objection to a saved report or figure. Keep or close it with a reply and optional supplementary run. A follow-up opens an editable plan. Verify issues manually, including licensing and privacy. Checks only recognize explicit identifiers and common interval notation. Export the current checklist and response history. No journal submission or message is sent.
9. **Handoff.** Decisions, replies and templates are stored as ordinary Studio records and travel in the evidence bundle. Imported templates remain inactive until reviewed. Research map compares linked rebuild sample hashes. Share changed research through a new archive. There is no cloud synchronization or automatic conflict merge.

For missing declared input files, supply reviewed copies in incoming/sources/ under the receiving project, preserving their original relative paths. Rebuild rejects symbolic links and changed hashes. It never looks elsewhere for matching filenames.

## Research work areas

The question picker remembers a selection per project. Until you select a question, it follows the latest question. Choose **All questions** for unassigned work. An explicit link on a frozen version takes precedence over a later change to its draft. Findings linked to several runs require every run to be in scope. The selector is a navigation aid, not an access boundary. Project files, the library, research map, tasks, protection history and project export remain shared. The assistant receives question and record identifiers in context. Existing conversations retain their history.

- **Overview** shows recent runs, pending hypotheses and a preview of up to six records and six metrics from small intact results (at most 200 samples). The newest usable run is a preview, not a declaration that the study's author designated it as primary. Open the evidence panel from a run or metric. Escape dismisses it.
- **Knowledge** places saved papers beside local PDFs and notes. Enter a project-relative PDF path, read a page and select from its extracted text. Text matching is independent of whether the quote supports the claim. Save changed paper notes before closing the project. Unsaved drafts are kept in memory while switching references.
- **Experiments** has a filterable table. Search words are matched across titles, commands, IDs, seeds and statuses. Select two to eight completed runs to inspect model-specific descriptive means. For a paired analysis choose two and explicitly check comparability. Unchecked means and missing scores are shown as dashes. Saved views are local to this project and question. Reset clears the filter and column layout.
- **Analysis** provides the editor, notebooks, samples, datasets, inspection and notebook promotion. Explicit assistant actions stage requests for review. Check attachments before sending.
- **Publishing** opens reports, figures, LaTeX, peer review and handoff. Revisions with the same title and kind show added and removed lines. These are text differences, not a scientific assessment. Handoff covers the whole project, including other questions.
- **Lab** holds environment, tasks and protection. Display density is in Settings › General and in the command palette. Use the sidebar control for more horizontal space. The original screen shortcuts remain available in addition to the six area shortcuts.
