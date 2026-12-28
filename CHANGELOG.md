# Changelog

The major changes in each Eisoptric Workbench release, for deciding whether to upgrade and what changes when you do. Every release is on [GitHub Releases](https://github.com/eisoptric/Workbench/releases) with its downloads, checksums and build provenance; versions below 1.0.0 are previews. Security fixes are also published as [GitHub security advisories](https://github.com/eisoptric/Workbench/security/advisories).

## Unreleased

### Security

- **Freezing and starting an experiment no longer run a git filter that the project's own settings name.** 0.8.0 set aside such filters only for a repository inside the project. Filters from your own git settings, and Git LFS, work as before.
- **Finishing a task no longer writes its data through a project link.** Data preserved from a task's own copy stays inside the granted project, while ordinary missing data folders are still made as needed.

## 0.8.1 (2026-12-28)

### Security

- **Claude Code's `Monitor` tool is turned off.** It runs commands outside the rules for Claude Code's shell, and 0.8.0 did not turn it off.
- **Claude Code no longer publishes pages from Eisoptric Workbench.** Its `Artifact` tools can put a page on your claude.ai account, and in Auto the app let them without asking. They are turned off in every mode.

### Added

- **Codex's models can be chosen from a list.** Settings → Models offered only Codex's default, and any other model had to be typed in by its ID. It now shows the models the Codex program itself lists, with their names. Without the program, or when it does not answer, the default and a typed ID work as before.

### Changed

- **Claude Code's models show which version each name stands for.** `opus`, `sonnet`, `haiku` and `fable` were listed as the newest, which was only the newest the installed Claude Code knew. The list now comes from the program and names the model behind each.
- **Codex 0.180.0 and Claude Code 2.1.358 (Agent SDK 0.3.358).** Download them in Settings → General to get their newer models.

### Fixed

- **Workspace opens with a run of the experiment it names.** It could show the newest run of another experiment under that name, such as "0 samples" for an experiment whose runs have 128.

## 0.8.0 (2026-12-26)

### Security

- **A project's hooks now run in the command sandbox.** Allowing a hook allows its command, but the script it names could change afterwards and run with all your rights. These hooks can write in the project and no longer reach the app's data or your credential folders, also where the sandbox is off for the assistant. Without a sandbox, such as on Linux without bubblewrap, they do not run, and a tool call that one should check first is refused. A hook that needs more can be added to your own in Settings › Hooks. Your own hooks, those of plugins and local MCP servers run as before.
- **What a remote host sends back can no longer be written outside the project through a link.** A link in place of a run's folder or the folder above it was followed, and one put there at the right moment could pass the check. Records and files from a host are now written through no link at all.
- **Imported research bundles no longer grant an assistant permission to run their commands.** Auto asks before freezing an experiment that came with a bundle, and before starting, resuming or queueing a version, here or on a host, that turns off isolation or passes through environment variables. A normal sandboxed experiment still freezes and starts without an extra approval, and Agent mode still follows its explicit ask-nothing setting.
- **Claude Code now asks before every tool change in Approve mode.** Browser, computer, research, Origin and external MCP writes now show an approval card, as file edits and commands already did; tools declared read-only still run without a card.
- **A tool called through the `mcp` tool is judged as the tool it is.** Allowing the wrapper also allowed whatever it called. Rules, hooks, the chat's mode and approvals now apply to the tool inside.
- **An allow rule for a command no longer covers a line that can run something else.** A saved rule such as `echo *` also allowed `echo $(another-program)`. Lines with substitutions, variables, redirections or syntax that shells read differently now go by the approval setting of the chat, and where a rule denies or holds back commands, they ask.
- **An MCP server can no longer send OAuth discovery into another private service.** Protected-resource metadata stays on the configured server, all other discovered destinations must use their trusted origin or public HTTPS, and discovery, registration and token requests neither follow redirects nor accept private DNS answers. Explicitly configured local MCP servers continue to work.
- **A project's approved permission rules are held again after any effective rule changes.** Approval now names the complete ordered policy and its source, so removing or weakening an overlapping deny or ask rule cannot silently reuse approval for a broader allow rule. Existing approvals use the earlier short fingerprint and ask to be reviewed once.
- The network log now also lists the pages the assistant opens with its web tool, the pages of the in-app browser's reader, and the downloads of Claude Code, Codex and uv, redirects included. These were missing since they moved into a shared library, though the README said every request was there.
- Making a run's own copy of a version writes and removes nothing through a link, so a cloned repository cannot lead it out of that copy. A commit that has files under one of its own links is refused.
- Freezing and starting an experiment no longer run a program that a repository's git settings name, such as `core.fsmonitor` or a filter of a repository inside the project.

### Fixed

- **Scores that are true or false are compared sample by sample.** They were left out as "not a number", so comparing by a scorer such as `correct` excluded every sample, while its mean was shown.
- **The assistant reads what a notebook's cells give**: their output, errors with the traceback, and the newest picture when its model can see. It used to learn only that the kernel was busy or idle. Outputs are saved in the notebook's file as Jupyter does, as a change of that turn that you can take back. With the notebook open you see them come in while you go on typing, and your own unsaved edits are saved together with them; of two outputs of a cell the newer stay. In a task the notebook is the task's own copy.
- **A notebook's kernel goes on while you look at another tab or screen.** It ended, with all it held in memory, as soon as you did. It ends when you close the notebook's tab, once the assistant's cells there are done, and what a cell gave meanwhile is there when you come back.
- **A notebook that is read again from disk is no longer marked as not saved**, which kept later changes to it from showing. Opened while a cell runs, it shows that cell's output from the start, not its tail after last week's.
- **Models on an API key or a local server get skills and starter programs whole.** Anything over 8,000 characters lost its middle: about 30 of the 70 skills were missing from the list, and 7 of the 9 programs did not run as copied. A skill whose description is written on the lines below `description:` is read too.
- **A project with another repository inside it can be frozen**, such as a cloned benchmark or a submodule. It was refused with "Is a directory". The version names the repository with its commit and the files you changed in it, and a run is refused, by the file's name, when they are others by then. The evidence lists it as not fixed by the version.
- **A script of the project can be started by its name**, such as `./run.sh`. It ended with "Permission denied", as the run's copy had lost the mark that it can be run.
- A look in the Finder, or git's own notes in a cloned model, no longer count as changed data or weights.
- A link that leads out of the project by a relative path, such as `data -> ../shared`, leads a run to the same place.
- A run no longer stays on Starting for good when the chat that started it is stopped at that moment, and Stop works while a run is starting. A run whose end could not be saved, on a full disk say, no longer stays on Running until the app restarts. Removing a project stops its runs.
- A program in an experiment's sandbox could leave a link where its log, its samples or its output folder belong, and have the app read out a file the sandbox hides from it, such as an SSH key. The app reads a run's records and files through no link now, here and on a host.
- The app connects to a host for a run's file only when it started that run there from this computer. A project you got from somebody else could name a host, and a program on it, of its own.
- Runs on a host: results come in when much piled up while the app was closed; a run is waited for while its project's disk is away; a file that stayed on the host opens; a program that writes its samples anew each time completes; a queue goes on after you install the worker of a new version. Removing a project stops its runs on hosts too, and **Stop waiting** lets go of a run whose machine is gone.
- A chat hears of its runs when a sub-agent was asked something meanwhile, when it was stopped while the run was starting, and when another run is on a machine that is gone. A failed check and the end of a run no longer start two turns at once.
- Tasks: the list shows how every task stands, not only the open one, and no longer has git look about 20 times a second while a task waits for a run on a host.
- A task in a project that is a folder of a larger repository works in that folder. From a task's own copy, a data set it made for itself is taken as it is, and submodules, cloned data sets and a model's weights are found. A version keeps its commit when git would tidy it away.
- Notebooks: coming back to a tab while a cell runs shows that run from its beginning and never mixes two runs; without cell ids, a moved cell is asked about instead of getting another cell's output; reverting a turn asks first when the file was changed since.
- Experiments with very many data files start and end much faster.
- Freezing again after `chmod +x` makes a version that can start the script. The earlier one came back, and failed the same way.
- A paper known by its arXiv DOI is no longer marked "DOI does not match" in Literature, and a DOI in Chinese text is read without the mark after it.
- A run that quitting the app cut short is told of when the app opens again, with what else ended meanwhile.
- **Merging a task no longer deletes the data its runs were measured on.** Data that git ignores and a version was frozen on moves to the project. When the project has another file by that name, the merge stops and says so.
- **Text that is not saved survives going to another project.** Only the open tab's was kept, and a large notebook's was not. A notebook that prints while you go to another file can no longer end up in that file.
- Notebooks: outputs show again after a kernel was replaced, and **Reload from disk** during a run no longer mixes that run with older output.
- A task that you merge or discard while its work is checked no longer goes on in your project. Tasks shows when work is still being checked, and when a task stopped before it was finished. The chat that started a task hears of its end once.
- **Stop waiting** reaches the host once it answers, also after a restart of the app, and what came in is sealed. A worker that hangs is noticed. An analysis on a host completes, and versions with very many files start there.
- What a program leaves in place of a run's records can no longer keep the run going, or the app from opening.
- An analysis of runs from a host is frozen with their files, or says which are missing. A chat's own data set is not mixed with the project's.
- Check the figures finds averages over seeds when the version was also run by hand or changed since.
- An exported page reads each run afresh. It tells imported results and missing samples apart, includes SVG figures, and says what it leaves out.
- A slow local model has time for a long reply. After a declined message a chat goes on, and a reply that the provider broke off is no longer shown as complete.
- Machines rented on GPUtw at the same moment, from two chats of a project, all stay in the list. One could go missing and could then not be stopped from the app.
- An extended review that lacked an answer asks again for it when the study resumes, instead of going on with the report.
- A report inserted into an open TeX source can be saved there. It was refused as if the file had changed meanwhile.
- A script started by its name, such as `./run.sh`, also runs in a study that was rebuilt from a bundle.
- **Notifications show on macOS.** The app never asked for permission, so macOS filed them as refused and nobody saw them. It now asks at the first one. Where an earlier version ran, macOS may keep that refusal: Settings › General then says so and opens the place to allow them. A Focus still holds them back.
- On macOS the end of a cell, a run or a reply shows at once. The web view could hold back the last piece of a burst for up to 20 seconds, so that a cell that had ended still said Running.
- The steps of a training run are listed in order, 5, 50, 200, 800, in tables and figures. An exported page shows the scores of the last steps, which it left out, and says which runs come from an imported archive.
- In Experiments, a run that has only files opens its files. It led to the samples of another run.
- Compute: an earlier queue says how many of its jobs failed, and the newest version stands first, with the seed of one that was made for it.
- Settings › About shows the runtime's real version.
- The assistant's turn ends with an error when something goes wrong inside the app, instead of standing there as working until you press Stop.
- Results whose score column holds true and false can be imported. Only numbers were accepted.
- **An answer that was cut off or declined no longer passes for a finished one.** With a model on an API key or a local server, a reply that reached its length limit ended without a word, and one that the provider declined was an empty "Completed". The chat now says which it was, with a button to go on, or with what the provider says of it. A tool call that a reply was cut in is not run, so it cannot save half a file. Autopilot goes on by itself. A reply has room for 16,000 tokens instead of 4,000.
- **A run on a host survives an update of the app.** It went on there, but the app could no longer ask about it: it stayed on Running for good and could not be stopped. It now says that its host needs the matching worker, and its results come in once you have installed it in Environment.
- **A task can run experiments on data and environments that git ignores**, such as `data/` and `.venv`. Its own copy of the project has none of them, so the run failed. Freezing and running from a task now find them in the project.
- **Runs over SSH and Slurm get the same checks as runs here** when they end: the planned estimate is recomputed from the sealed samples, and a different number of samples than last time gives a warning.
- On Linux, a run reads data that the project reaches through a link, such as a `data` folder on shared storage. The sandbox hid the link, so the folder was missing.
- **On Linux, programs in the sandbox find the GPU.** The sandbox hid NVIDIA and AMD devices, so CUDA was missing in runs, notebooks, the environment check and the assistant's commands. The evidence lists the devices a run could use, and a choice of GPU such as `CUDA_VISIBLE_DEVICES` reaches the assistant's commands and, for AMD, runs too. The training and steering programs also use the GPU of Apple silicon.
- **Figures and outputs can be saved from the app.** Export PNG, Export PDF and Download did nothing in the app's window. The file now goes to your Downloads folder, never over another one, and the app says so.
- The switch for notifications in Settings › General turns them off. It did nothing before. Sub-agents no longer send notifications of their own, except when one waits for your decision.
- A task you wrote to again reports its newest answer, not its first, and a chat that is busy with a later message is not started a second time by a report.
- The evidence inspector counts both list and grouped input declarations, so frozen files no longer appear as undeclared.
- Home no longer asks you to write down a question you already wrote. When the chosen question has no experiments, Experiments says so and offers to show them all, instead of saying none exist. In Deliverables, the evidence scope lists every question by its title and starts on the one you chose. In a narrow window, where the sidebar shows only icons, the area's name and its pages are in a row above the page.
- Tasks lists a changed file by its whole name. The first one lost its first letter, for example EADME.md.
- Messages about something that worked are no longer shown as errors. In a small window, the evidence inspector takes the assistant's place instead of covering the page, and the window no longer scrolls away as you move through a long list of samples.
- Code selected in the editor stays readable in the dark theme, its find and go-to-line panels are in the interface's language, and Clear terminal no longer covers the output. Text selected in a paper keeps its line breaks.
- Samples checks what differs against every run shown, not only the first. In Replay, the list follows the step that is playing.
- Figures for the declared paired metric now use the same asymmetric percentile bounds as the sealed score check. Missing checks leave the planned interval unavailable. Saved figures retain the method and sample hash for review and insertion into LaTeX tables.
- With Crossref enabled, Studio checks citations in newly archived Markdown reports linked in the final answer, even if the assistant only gives a short summary in chat.
- Studio tells the assistant how to keep shared sample inputs separate from the intervention so valid comparisons survive pairing.
- On a new project, the research assistant can check the system Python version for standard-library experiments without changing the interpreter. Selecting an interpreter still needs approval.
- Crossref searches and DOI checks wait and retry after temporary rate limits or gateway errors.
- Studio keeps reviewer instructions separate from the final report task, including on resume. It recognizes DOI links in Markdown and omits page numbers for references without a local paper.
- Resizing a window keeps the editor and sample review readable. The assistant opens over the workspace in small windows and keeps unsent text when closed.
- Home keeps text typed while a question or hypothesis is being saved. The command palette keeps keyboard selections visible and waits for text composition to finish.
- Workspace keeps edits made during a save or a background reload. Switching files or chats no longer lets a late reply replace the new view.
- Live experiments keep the sample pages and selection you were reading. Training charts pick up the final metrics even when the run finishes during a refresh.

### Changed

- **An older version runs again as it was frozen, whatever the project has become since.** Its files come from git and from the copies saved with it, so a queue goes on while you edit. The run says when the project had moved on. Only what a version keeps by its hash alone, such as data outside git and local weights, still has to be there unchanged, and the message names what is not. Experiments has a Run again button beside each version.
- **A calmer, more modern look on every screen.** Warm grays in both themes, the Eisoptric pigments and a faint gradient behind the work area, with far fewer lines and boxes. One bar above the page holds the project and its research question. The sidebar marks only the page you are on. Pages share one width and one left edge, groups no longer sit in frames inside frames, and each screen has one filled button, for what the screen is for. Checkboxes, sliders, progress bars and the arrows of what opens in place are now the app's own, in both themes.
- A state looks the same everywhere: a dot and a word, blue while something is going on, green when it is done, amber when it wants you, red when it went wrong, and violet for what the assistant wrote and nobody has signed off. Text keeps at least 4.5:1 contrast on every surface, and neighboring chart colors stay apart for color-blind readers.
- Experiments starts with the runs and one experiment's record. What the next version will freeze, and comparing, importing, exporting and running elsewhere, are closed lines under it that say what they hold. Export and delete are in the ⋯ menu beside the experiment's name.
- Mean scores are drawn from a zero line, so a negative score points the other way. Training curves have round numbers on their axes and show the step and value under the pointer. Figures name every model in full, also with eight or more of them, and have round values on their axis.
- Times are short in lists, whole when you point at them, and written in the interface's language. Runs are named by their experiment and version instead of by their ID.
- Display density moved from the title bar to Settings › General, and is still in Commands (⌘K), which now groups its commands.
- Navigate six work areas with a project-specific question selector. Home shows recent results, pending decisions and issues. Inspect evidence without losing your place.
- Filter, sort and select runs, compare score summaries, export a selection or open a paired comparison. Search and column choices stay on this device.
- Read papers alongside local PDFs and notes. Select text to stage a quote or an assistant request. Review draft differences and handoff checks, collapse the sidebar and expand charts or tables.
- Tasks groups the conversation, changed files and activity in one view. Search tasks by title or branch, and search loaded samples by ID.
- Remote setup in Environment expands on demand.
- The desktop app now uses Eisoptric’s Vellum and Nocturne palettes and locally bundled typefaces. Home puts the workspace and sample review first and shows progress through the first study.
- Chat shares one live stream per active turn. Workspace and Experiments reload only the affected lists when the runtime identifies what changed.
- Long training charts keep peaks and dips while limiting the number of points drawn. Drafts are written in batches while typing.

### Added

- **A queue of runs that goes on without you looking.** Experiments, Compute lines up a version with several seeds. The app works through them whatever the window shows, side by side with a GPU each if you like, goes on past a failed one if you let it, and takes up again after a restart. A job's time limit leaves out the time the computer sleeps. Seeds are now versions of the same experiment instead of an experiment each. Before, the queue stopped as soon as you left the page. The assistant can queue runs too.
- **You are told when an experiment run or a queue ends**, with a notification that opens it. The chat that started them hears as well and goes on with what you asked, without holding a turn open for hours.
- **An example study to look around in.** Overview, the tour and Commands (⌘K) open a small finished study as a project of its own: seven runs to read sample by sample, a figure, findings and a report, in English or Traditional Chinese. Its two programs need Python 3 and nothing else, so you can run them again beside the runs that came with it.
- A research bundle carries what its runs wrote, files of up to 1 MiB each. A bundle made by this version opens in this version or a later one.
- **Show a report to somebody who does not have the app.** Export page in Deliverables makes one file that opens in any browser: the report, the figures of the runs it cites, and a table of those runs with their scores and whether their samples are still as sealed. It loads nothing from the network.
- **A figure or a number that comes from several runs has a record of its own.** An experiment can name finished runs as what it reads. Its script finds their samples, metrics and files, its version holds the hash of each, and its evidence names them, so a figure in a report leads to the code and the runs behind it.
- **What a hypothesis, a question or a finding said before it was reworded stays with it**, with who worded it and until when. Overview says when a hypothesis was reworded after a run had tested it.
- **See what a run wrote and printed, in the app.** Files beside a run lists its pictures, tables, papers, notes and logs, shows the one you choose, and saves it to your Downloads folder.
- **What a run wrote on its host comes back with it**: every output file of up to 1 MiB. A larger one stays there and is brought when it is opened.
- A task that waits for runs it started says so, instead of "Ready for review", and goes on by itself when they end.
- **Check the figures in an answer or a report against your records.** Under an answer, and over a report in Deliverables, "Check the figures" says which numbers a run really has, which belong to a run the text does not name, and which are nowhere, with the nearest one there is. A number that is only among the settings or in a log, where a made-up one would be found too, is not counted as there. Averages over seeds are found, and what was not looked through is said. It also names cited runs that failed or changed. No model takes part. The assistant makes the same check before it hands in results.
- **Get a second opinion on an answer.** A new chat that can only read takes the answer apart against the records: what they support, what they contradict and what is missing.
- **The assistant finds papers and checks references by itself**, at arXiv, OpenAlex, Semantic Scholar and Crossref, with abstracts and links. It checks that each reference exists before writing it down, by DOI, arXiv identifier or title. The library shows abstracts and links too, looks for every word on arXiv instead of any, and finds preprints and data sets by their DOI.
- **A run records its Python and all its packages** when the command shows which Python that is, with the commit of a package installed from git. After `conda run`, `conda activate` or `module load` it cannot tell, and says how to name it. When a run's packages are not those of the experiment's last one, it says which changed, and a comparison of two runs names what differs: a library can move a score by itself. This works for runs over SSH too.
- The assistant can rent a GPU machine on GPUtw for a run, connect it as the project's remote host, set it up and stop it afterwards. Add your GPUtw API key in Environment; it stays in the app and is sent only to GPUtw. Every rental waits for your approval in the chat, in every mode including Agent, and every machine stops itself after at most a day. Environment lists the machines it rented, with their hourly price, and can stop them. Remote hosts can now be written as `ssh://user@host:port`.
- For Google Colab, the assistant prepares a notebook you open and run there, and imports its results back marked as imported. Colab offers no way for the app to start a runtime or sign in to one.
- Search OpenAlex, arXiv or Semantic Scholar on request, bring in Zotero CSL JSON and compare paper evidence. Branch a question, log decisions and check published table cells against a frozen run.
- Turn Python notebooks into reviewable experiments. Schedule bounded seed sweeps locally, over SSH or through a Slurm worker. Share procedures as inert templates.
- Review a manuscript with up to six independent chats, attach comments to saved versions, record supplementary runs and export point-by-point replies.
- Freeze paired bootstrap specifications, independently check local sealed scores, and sign off corrected estimates with a reviewer and reason. Study progress separates evidence and human review.
- Preview archived source hashes, rebuild self-contained studies in a new folder and run them separately. Reports can follow one question. Samples can retain counterexamples with quality and direction.
- Review grouped literature attachments, original Markdown manuscripts, small-effect values and compact tool histories. Model changes refresh the open assistant and authorized hypothesis changes carry revision details.
- Workbench can use an existing Codex CLI login when the runtime operator explicitly selects its executable. The app leaves login management to that CLI.
- Studio runs an editable research plan in a new Auto chat, with optional Crossref searches and two independent read-only reviews. Save reports, follow their evidence and export project bundles.
- Compare papers, check quoted passages, version figures and compile LaTeX beside its PDF. Replay project records and chat actions, run single-option ablations and follow SSH jobs from the same project.

## 0.7.2 (2026-12-13)

### Security

- **Two libraries with published security advisories are updated.** serde_json, which reads the JSON the app receives from model providers, MCP servers and agents, is now 1.0.157: before it, parsing a value from untrusted input could overflow the stack (RUSTSEC-2026-0650), and reading a raw value out of a map skipped its validation (RUSTSEC-2026-0649). DOMPurify, which cleans the documentation a language server shows when you hover over code, is now 3.5.1, past two high-severity advisories (GHSA-qm7q-q8h9-jg8q, GHSA-hrxw-jjj6-2g2j).

## 0.7.1 (2026-11-23)

### Changed

- **The low-level runtime crates are now in their own open-source repository, [eisoptric/workbench-sdk](https://github.com/eisoptric/workbench-sdk).** The process and command sandbox (`workbench-sandbox`, `workbench-appcontainer`), desktop automation (`workbench-computer`), browser automation (`workbench-browser`) and verified archive downloads (`workbench-programs`) are decoupled from the app's own domain types and published with zero internal cross-crate dependencies.
- **MCP connections now run on the official Rust MCP SDK (`rmcp`), and telemetry export on the official OpenTelemetry crates.** Both local stdio and remote Streamable HTTP MCP servers connect through `rmcp`, keeping the same OAuth sign-in, token refresh, public-host checks and network logging.

## 0.7.0 (2026-11-20)

### Changed

- **Saturn is now Workbench, by Eisoptric.** The app, its window, the Dock, the installers and the `workbench` command (was `saturn`) are named Workbench, and the repository moved to [eisoptric/Workbench](https://github.com/eisoptric/Workbench). Updates still come from GitHub Releases; the app identifier is now `com.eisoptric.desktop`, so macOS and Windows treat it as a new app.
- **Your data is in new places, and what was there before is not carried over.** The data folder is `~/.workbench-app` (was `~/.saturn-app`), a project's research is in `.workbench/` (was `.saturn/`), the variables are `WORKBENCH_*` (was `SATURN_*`, for example `WORKBENCH_DATA_DIR`, `WORKBENCH_RUN_SAMPLES`), and the helper a run imports is `workbench_run.py`. Saved API keys are sealed under a new label, so they have to be entered again. To keep earlier work, move `.saturn/` to `.workbench/` in each project before opening it.
- **A new icon: the Speculum.** A capital E faces its reflection across a gilt mirror line, inside a ring, on the Nocturne night ground. It replaces the ringed planet in the Dock, the taskbar, Settings → About and the pointer the assistant draws while it uses the computer, which now glows in the icon's ivory.
- **Windows installers are signed with a new certificate.** The publisher reads Eisoptric (was Saturn Technology Project), and the SHA-1 thumbprint to check is `9D9E3A5CDA1828A13D6F23C75E5D58E9E4E6ED8A` (was `D285DA42…C786`). The certificate is still self-signed, so Windows still names an unknown publisher when it asks.
- **The old Saturn app stays where it is.** Because the identifier changed, installing Workbench does not replace Saturn: both are installed side by side, and Saturn still opens with everything it had in `~/.saturn-app`. Keep it until you have what you need from it, then delete it as you would any app.
- **Remote hosts need the worker installed again.** Workbench keeps its worker in `~/.workbench/worker` on an SSH host and reports a host that only has Saturn's as having none; Environment offers to install it. Saturn's worker in `~/.saturn/worker` is no longer used and can be deleted.
- **The app no longer names itself in what it says.** Screens, messages, the tour, notifications, the assistant's instructions and the files it writes into a project say "the app" (本 App in Chinese) where they named it; only Settings → About carries the brand. Commits the app makes are authored by Workbench and titled by the chat alone, without a name in front. The Keychain entry is named Workbench.
- Headers the runtime sends and reads start with `Eisoptric-` or `X-Eisoptric-` (was `Saturn-`, `X-Saturn-`).

## 0.6.4 (2026-11-16)

How Windows was tried: on Windows 11 for ARM in a virtual machine, running the x64 build under emulation, signed in as an administrator. Nothing in this version or the Windows work before it has been tried on x64 hardware, or under a standard (non-administrator) account, where the sandbox's **Set up** asks for an administrator's password instead of a yes.

### Added

- **Windows: closing the window asks first while something is still working.** Closing Saturn's window quits it, and quitting stops what it was doing. When a chat is still answering, an experiment run is going on this computer or a background command is running, Saturn now names them and asks before it quits; otherwise it quits at once.

### Fixed

- **Windows: computer use types every character into Windows 11's Notepad.** Typed text came out scrambled: letters repeated or replaced, and everything after Chinese text lost, with an English keyboard or Bopomofo. Text is now pasted, as on macOS, and your clipboard is put back afterwards; what Saturn pastes is kept out of clipboard history and cloud clipboard.
- **A short experiment run shows what it cost.** Runs were read every two seconds, so a run of a second or two had one reading, taken as it started, with no memory yet. A run is now read after a quarter, a half and a whole second, then every two seconds as before.
- **Why the sandbox is off is shown in your language.** Settings → General → Sandbox gave the reason (the setup not run, the administrator prompt declined, bubblewrap missing) in English inside a Chinese sentence.

### Changed

- **Automations (scheduled prompts) are removed.** They were only reachable from Settings → Still running, where an automation from the earlier interface could be turned off. Saturn no longer runs them on a schedule, agents no longer have the `automation_` tools, and the `/automations` routes are gone (a script that called them now gets a 404). Automations you saved stay in `state.json` but no longer run. The rest of that toolkit (widget templates, rules and skills, legacy workflows and plugins) is now called **Customizations**; agents that had Automations get Customizations, and tools you turned off stay off. The Background Model setting now only writes memory notes.
- **The README no longer points to a Saturn SDK.** Its repository is no longer offered; scripts reach the same local API directly (README, Local API) or through the `saturn` command.

## 0.6.3 (2026-11-15)

### Added

- **Windows: a sandbox for commands and experiment runs, once it is set up.** Windows had no sandbox; a command ran as you. It can now run in an AppContainer, which reads and writes only what Saturn opens to it: the project folder, a temporary folder, the package caches and the folders on `PATH`. A run reads its snapshot and writes its own records and output, as on macOS and Linux, and with the network off nothing leaves the computer. It is off until a one-time setup has run as an administrator: **Settings → General → Sandbox** says so and has a **Set up** button, and `saturn-server.exe --appcontainer-setup` does the same from a terminal (the README says what it opens and why). Until then commands run as before and say so. Two differences from the other systems remain. A sandboxed command cannot reach a server on the same computer outside the sandbox (`localhost`, a local model server included), even with the network on. And Saturn adds entries to the access lists of the folders it opens, which stay.
- **Windows: experiments run.** Starting a run on Windows answered "not supported yet". A version's command now runs there through `cmd`, from its own checked snapshot, with its evidence, resuming and stopping as on macOS and Linux. One difference: a run cannot be paused.
- **Windows: the environment check, notebooks, looking inside a model and language servers work.** Each of these refused on Windows. The project's Python is found the Windows way (`python.exe`, `.venv\Scripts`), and a language server as an `.exe` or the `.cmd` npm writes. Reading Parquet and dataset folders through the project's Python is no longer refused either, but has not been tried on Windows with a real Python yet.

### Fixed

- **Windows: the Terminal panel reports the right folder and exit code.** After a command it showed the folder from before the command ran, so `cd` seemed to do nothing, and every command read as having succeeded.
- **Windows: Claude Code and Codex are given the project folder in its plain form.** They were handed its `\\?\` long-path spelling.
- **Windows: removing a program Saturn downloaded no longer fails with "Access is denied".** Windows holds a program's file for a moment after it ends; Saturn now tries again.
- **The message for a missing ffmpeg no longer tells Windows and Linux users to use Homebrew.**

## 0.6.2 (2026-11-12)

### Fixed

- **Windows: Saturn starts on a computer without the Visual C++ runtime.** The runtime and the `saturn` command needed `VCRUNTIME140.dll`, which Windows does not come with, so on a new Windows the app showed "Runtime off" and a system error for each attempt to start it. Both now carry the C runtime inside them, as the app's own program already did. Until you have this version, installing Microsoft's Visual C++ Redistributable (x64) makes 0.6.1 and earlier start.
- **Windows: the first project is no longer Saturn's own installation folder.** On Windows the app starts its runtime in the folder it is installed in, and the runtime made that folder the first project, named Saturn; allowing access to it would have let agents write beside Saturn's programs. The first project is now the Workspace folder in Saturn's data, as on macOS, and a first project an earlier version left on the installation folder moves there when Saturn starts. If you allowed access to that project, look at what is in the installation folder (`%LOCALAPPDATA%\Saturn`).
- **Windows: no second set of window buttons in the corner of the screen.** The see-through window Saturn draws the assistant's pointer in also drew Minimize, Maximize and Close at the top right of the screen. They did nothing, covered the main window's own Maximize and Close when it reached that corner, and stayed after the window was closed.
- **Windows: closing the window quits Saturn.** Close left Saturn and its runtime running with no window, no icon to bring it back and no way to quit but Task Manager. Closing the window now quits, which is also when a downloaded update installs; minimize the window to keep work running. On macOS, as before, the app stays in the Dock.
- **The window opens inside a small display.** Saturn's usual window is 840 points tall, more than a 13-inch display at 200% leaves above the taskbar, so it opened over the taskbar with its lower edge off the screen. On a display with less room the window now takes what fits.
- **Windows: shortcuts are shown with Ctrl.** The title bar, the command list, Settings and the tour showed the Mac's sign ("Commands ⌘K") for keys that are pressed with Ctrl on Windows; they now read "Ctrl+K". The access dialog no longer says what macOS may ask.
- **Dark theme: the row under the pointer shows in dialogs and menus.** The dark theme's highlight was the same solid color as a dialog or a menu, so in Settings' list, for one, the row under the pointer looked like the others and the chosen row lost its mark while the pointer was on it. The highlight is now a light veil that shows on any surface, as the light theme's already was.
- **A background command that has ended has all of its output.** A command an agent started in the background could be reported as ended a moment before its last lines were read, so the agent, reading it then, saw the output cut short. Its end is now recorded once its output has been read.
- **A long file path no longer runs out of the assistant's step list.** While the assistant worked, the line naming what it was doing was not cut to fit, so a long command or path ran past its box, and on Windows a file's whole path (`C:\…`) was shown where macOS shows its last two parts. A step now names a file by the end of its path on both, and the line is cut to fit.

### Changed

- **Saturn no longer carries a list of each provider's models.** The lists built into Saturn went out of date with every model release. For Claude, OpenAI, Gemini and DeepSeek, Settings → Models now shows what the provider lists for your key: the saved one, or the one you are typing in the form, before anything is saved. A model connected from that list keeps the name and the context window its provider gives it, where Saturn used to assume 200,000 tokens for every Claude model. Without a key the model ID is typed in. Claude Code and Codex offer names that follow their newest models (`opus`, `sonnet`, `haiku`, `fable`, or the program's own default) instead of versions; models you already connected keep working as they are. A model connected by its ID alone is now named by that ID.
- **What a Claude model accepts is asked of Anthropic, not read from its name.** Saturn decided whether to send adaptive thinking, an effort and a temperature by patterns in the model's ID, which had to be kept up with each new family. It now uses what Anthropic's list says of the model, saved on the connection when the model is connected from the list; a model connected earlier or by its ID is asked about once, the first time it is used, with one request to the address its requests already go to. A model Anthropic says nothing of, behind a proxy for one, is asked as a current model, and a setting it refuses is dropped and the request sent again, as before.

## 0.6.1 (2026-11-11)

### Security

- **A command an agent runs can no longer read Saturn's token or keys.** The sandbox around shell commands limited only where they could write, so a command that matched no risky pattern, run without a card in the default mode, could read the runtime's token and both halves of the key store, send them anywhere, and use the token to turn its own sandbox off. Commands now can neither read nor write Saturn's data folder or the usual credential folders (`~/.ssh`, `~/.aws`, `~/.config/gh`, `.npmrc` and the like). If a command of yours needs one of these, run it with the sandbox off, which asks first.
- **A project's instruction files and skills reach agents only once you allow them.** `AGENTS.md`, `CLAUDE.md`, `.saturn/rules`, `.agents/rules`, `.cursorrules` and the project's skills went into every agent's prompt as instructions to follow, though a cloned repository brings them. They are now held until you read and allow that exact content: the research assistant shows a line with Review, and Settings → Projects has them too. Any change, an agent's own new rule included, asks again. The rules you save in Saturn always apply, and a project's skill can no longer replace one of Saturn's research skills by taking its name.
- **The project's Python, its environment jobs and its check command run in the sandbox.** Saturn ran the project's interpreter (for the environment check, notebooks, looking inside a model, reading data and the language server), environment installs and the project's check command with your whole environment and no sandbox, so a cloned project's environment could run code with full access as soon as a Python file was opened. They now run in the project's command sandbox, the check command with PATH alone, and its output goes back to the agent marked as output. The assistant changing the project's interpreter asks first.
- **The desktop app no longer hands its token to whatever listens on the runtime's port.** While it waited for the runtime it sent the long-lived token with every health check, so a program of another user holding port 4700 could take it. The health check carries no token, each time the app opens the runtime gets a new one, the interface sends it only once the app has seen its own runtime answer, and no program Saturn starts inherits it.
- **Fewer ways for an injected agent to act or persist without you.** A file patch is judged by the files it touches, so a rule like `files: write secrets/**` or a `.claude/settings.json` `Edit(...)` deny now stops it, and deleting a file asks; a rule allowing a shell or launcher with a wildcard (`sh *`, `env *`) is refused like `*`; commands that reach for Saturn's keys or a key store ask; a task delegated to another agent asks at least as much as the chat it came from; creating, enabling or running an automation asks; in Ask and Plan chats the web tool and the browser open only plain addresses, not one whose query or path could carry what the chat read; memory notes come only from what you typed; a model's source can no longer open Saturn's data to an experiment run.
- **Fewer places a secret can show.** Claude Code no longer inherits other services' credentials from your environment (it keeps Anthropic's, and AWS and Google ones for Bedrock and Vertex); the network log leaves out a path segment long enough to be a token, as it already did the query string.

### Fixed

- **Signing in to an MCP server in the browser works.** Connecting a remote server that needs a sign-in now opens its sign-in page, and the browser's return to Saturn finishes it; before, the return address did not exist, and such a server could only fail with "requires sign-in". The return finishes only a sign-in Saturn started, once. A server waiting for its sign-in has a Connect button.
- **Windows: opening an address in the browser no longer goes through cmd**, which would have read an `&` in it as a second command.
- **The access dialog keeps its buttons inside it.** A long folder path widened the dialog's content past its edge, so the note under it and Cancel and Allow Access sat over the window behind. The whole path now wraps inside the dialog, in that dialog and in Edit Workspace.

### Changed

- **The project list says where each project is, and adding one stands apart.** The list at the top of the window shows each project's folder under its name, with the home folder written `~`, and a line sets "Add a project folder…" off from the projects. The name is given the room it needs, up to a limit, instead of a fixed width that cut a long one short.
- **Group chats, prompt commands and the editor's completion routes are gone from the runtime.** No screen has opened a group chat since 0.4.0, run a plugin's `/` command or asked for an inline completion, so the routes behind them (`/groups`, `/commands`, `/complete`) and their code are removed; a script that called them now gets a 404. A plugin still installs with its skills, hooks and MCP servers, and Settings → Plugins no longer counts its commands. Groups and their messages from an earlier version stay in `state.json`. A group's turn that such a version left waiting for an approval or asleep is ended when Saturn starts, with the reason, instead of going on under the agent's own approval setting. Usage already recorded for completions still shows in the usage summary.

### Added

- **A computer without Python gets one from Saturn.** When neither uv nor Python is found, Environment offers to download uv (about 15 MB, from its GitHub release, checked against a checksum pinned in Saturn, like the Claude Code and Codex downloads), and making the managed environment then has uv install a Python first, the version you chose or the newest stable, before the environment is made from it. A computer with Python but no uv is offered the same download, since uv is what lets a Python version be picked. Saturn's copy of uv can be removed like the other programs; the Python uv installed stays in uv's own folder.

## 0.6.0 (2026-11-09)

### Security

- **Permission rules now govern Claude Code and Codex turns.** The rules under Settings → Permissions and in a project's `.saturn/settings.json` or `.claude/settings.json` were consulted only by Saturn's own agent loop; a Claude Code turn asked by its own approval setting alone, and a Codex turn asked only in Review mode. A deny now refuses the call and tells the program why, an allow runs it without a card in any mode, and an ask asks even in Bypass, naming the rule on the card. Claude Code's `Bash` is judged as the `code` tool and its file tools as `files`, by action and path; a Saturn skill is judged by its own name. Codex runs its own shell commands and edits without asking Saturn, so a rule cannot reach those.

### Fixed

- **Windows: Saturn no longer opens a terminal window beside the app.** The app started its runtime as a console program, so Windows gave the runtime a console window of its own, which showed its log for as long as Saturn ran. The runtime is now started without one, and every program the runtime starts in turn (git, Python, ssh, MCP servers, the desktop helper, nvidia-smi and the rest) is started without a window too, since a program started by a process without a console would otherwise get a visible one. The runtime's log still reaches the app, which shows its last lines when the runtime fails to start. Windows has only been type-checked for this change, not run.
- **Windows: uv and Python on PATH are found, and the managed environment can be made.** Environment looked for programs named `uv` and `python3` as Unix spells them, so on Windows it found neither `uv.exe` nor `python.exe` and offered no way to make the environment; and its jobs ran through `/bin/sh`, which Windows does not have. Programs are now looked for as Windows spells them (the Store's empty `python.exe` alias does not count), the environment is made with the Python that was found, and the jobs run through cmd with its own quoting. Type-checked for Windows, not run there.
- **The training template's checkpoints now carry the GPU's random state, and a resume reports only what it put back.** `train_loop.py` saved torch's CPU generator alone, so a run resumed on CUDA would have drawn its dropout and sampling noise from a fresh generator while its report said `rng` was restored; in fact a resume on a GPU stopped before that with "RNG state must be a torch.ByteTensor", because loading the checkpoint onto the device moved the generator's state there too. The checkpoint now holds each generator by name, Python's, NumPy's, the CPU's and every CUDA device's, and the resume report names each one restored (`rng:cpu`, `rng:cuda`) and lists under `notRestored` any the checkpoint held but this machine could not take, such as CUDA state from another number of devices. The skills on resuming say the same, and that a resumed GPU run agrees with an uninterrupted one only to within its kernels' nondeterminism. A program copied from the earlier template keeps its old behavior until the two functions are copied again.
- **A remote job's output comes back as fast as SSH carries it, and a long training log no longer stops it.** Each exchange with the worker carried at most 128 KiB per output and the next waited a second, so a busy log fell minutes behind, and any output past 64 MiB stopped synchronization. Parts are now up to 1 MiB and follow one another while more is waiting, and logs, metrics and resource readings may reach 1 GiB each. Install the worker again on each SSH host after upgrading.
- **The research assistant is made only once.** When two screens asked for the assistant at the same moment on a first start, each could make one, and chats were split between them. They now share the one being made.
- **The Workspace terminal keeps what a command set for the next one.** Each command runs in a new shell, so `source .venv/bin/activate`, `export` or a shell function used to be gone by the next command, and Python ran outside the virtual environment. Each terminal panel now carries its environment, functions and shell variables from one command to the next, so an activated environment stays active and `deactivate` restores the old `PATH`. (An alias carries over only in bash; zsh does not apply aliases inside a script.) A new project's terminal starts fresh. The environment stays inside Saturn's runtime and is never sent to the app. Not on Windows yet.

### Changed

- **Lists of choices show which option the pointer is on.** In the dark theme the highlighted option of a drop-down list (the assistant's Ask, Approve, Auto and Agent modes, a permission rule's allow, ask and deny) had no background of its own, since the highlight color was the list's own color, so only its explanation turning white marked it. The highlighted option is now tinted in both themes and its explanation stays muted, a list whose options carry explanations is wide enough for each to sit on one line, and the check beside the chosen option sits at the option's middle rather than on its first line.
- **The Environment screen's managed-environment card lines up.** Its first line (the `.venv`, whether it is in use, Use and Sync from lock file) was indented further than the Other packages field under it and carried a stray divider, and the card sat flush against the job-timeout field. The line now aligns with the field, "in use" is a badge rather than part of the sentence, the card stands off from the field, the timeout says what it applies to, and a project without a lock file is told so beside the Sync button instead of only in its tooltip. The job card under it is laid out the same way, with its log in its own box.
- **A remote run is followed over one SSH connection instead of one a second.** Saturn used to open a new SSH connection every second to ask the worker for new output. It now keeps one connection open while the run goes on, and the worker sends what the run writes as it is written, so samples and logs appear within a fraction of a second and the host sees one connection per run rather than thousands. A stop goes down the same connection. If the connection drops, Saturn says so, catches up a second later from what it already has, and opens it again; the computation on the host is never affected. The worker on the host must be this version of Saturn, as before.
- **LM Studio is now Local server, and MLX is part of it.** The provider under Settings → Models takes any model server on this computer with OpenAI-compatible endpoints: LM Studio, Ollama, vLLM, llama.cpp or `mlx_lm.server`, at the address you give. Saturn lists the models the server has loaded, leaving out embedding and reranking models, and sends no key. The separate MLX provider is gone, since it did nothing LM Studio's path did not; a model saved under it is a Local server model now, at the same address.
- **The semantic code index and its embedding models are gone.** No screen had reached the index since the research interface, and the assistant's tools never used it; the project's files, the research records and memory are what the assistant reads. The bundled embedding model, its download during packaging, the Hugging Face connection it allowed and the Embedding model setting go with it, so the package is about 120 MB smaller and the runtime no longer carries SQLite. An `index/` folder left in `~/.saturn-app` can be deleted.
- **The MCP marketplace is gone,** with its sign-in callback: nothing in the interface had listed or installed from it since the research interface. Servers installed from it earlier stay connected as ordinary MCP servers, and any MCP server is still added by its address or command under Settings → MCP & Skills.
- **Writing a finding in the Workspace is one card.** What you understood takes the full width, with its kind and Save beside each other under it, ⌘↵ (Ctrl+Enter) saves, and an empty list says where findings are kept.
- **The Workspace terminal is denser.** Lines sit at 1.45 times the text size instead of twice it, commands are closer together, and "Clear terminal" sits in the top corner instead of taking a row of its own, so more output fits in the panel.

### Added

- **Home offers to start from two evaluations you already have.** A project without results shows "Compare two evaluations" above the first-study checklist, and the results step offers it too: the assistant previews both files, imports them once you agree, pairs them by sample ID and lists the samples that regressed, so the question and hypothesis can follow once there is something to explain.
- **F12 follows a definition into an installed package.** Going to the definition of `torch.nn.Linear` or a standard-library function opens that file read-only in its own tab, at the definition. Only the selected Python's packages and the Rust toolchain's and crates' sources are read this way; anything else outside the project still is not.
- **The research assistant can have several chats in a project.** + starts a new chat, and the chat's name at the top of the panel opens the project's chats, most recently used first, where one is opened, renamed or deleted. A new chat is named after its first message, and each keeps its own messages and mode. A project opens on the chat it had open last, and a new chat is only kept once a message is sent in it. Your existing chat is kept and named after its first message.

## 0.5.1 (2026-11-08)

### Fixed

- **Workspace files can be created and renamed from the file tree.** New files open immediately, including empty notebooks. Renaming keeps open tabs and unsaved edits, checks an open file's revision, and refuses to overwrite an existing name. F2 renames a focused file.
- **The terminal prompt follows its output.** Commands appear immediately and output accumulates from top to bottom, with the next prompt underneath, rather than in a footer at the panel's bottom. Up/Down recalls commands and restores an unfinished line; Ctrl+L or `clear` clears the scrollback.
- **A training run that lists its checkpoints can register its analysis outputs again.** The checkpoint entries a program writes to its artifacts manifest, for resuming, made "artifacts from run" refuse the whole manifest. They are now passed over, and the figures and JSON beside them are registered.
- **Samples changed after a run was sealed are flagged wherever the run is listed.** The warning on the Experiments page never showed, because the list of runs did not check the seal; only the run's own Evidence did. The list, the Workspace's run tab and the Samples page now say so too.
- **The skills no longer tell a program to write where the sandbox refuses.** The checkpoint, pretraining and task skills said to save into the project folder, which a sandboxed run cannot write; they now say `SATURN_RUN_OUTPUT`, and a project folder only when the person has turned the sandbox off. The starter program writes its files to `SATURN_RUN_OUTPUT` as its own rules say, and the list of run variables is complete.
- **The documents match the runtime on remote runs:** the worker is started without nohup, the host checks every file of the version before running (the old "not certified identical" wording is gone from the docs and from the worker's note), the worker is installed from Environment rather than by hand, a run on the host gets only `SATURN_RESUME_FROM`, and a project's skill can also live in `.agents/skills` or `.claude/skills`.

### Changed

- **The source editor's Tab completes, advances snippet fields or indents**, with Shift+Tab to go back or outdent, local document-word suggestions alongside language completions, and entry-point/test snippets for Python. Python, JS/TS and JSX, Rust, JSON, Markdown, Shell, YAML, TOML, TeX and Lean have syntax support; JSON also reports syntax errors. Existing indentation and CRLF endings are preserved. Recent source tabs keep undo, cursor and scroll while the Workspace is open, and a status bar shows position, indentation, line endings and editing shortcuts. Project-wide type checking and definition navigation still need a language server.
- **The assistant's answers are drawn as Markdown.** Headings, lists, quotes, tables, links, bold and inline code show as such instead of as raw marks; fenced code stays a copyable snippet. A link opens in your browser.
- **A run's evidence shows more of what it records.** Expected: the version's inputs by role, its models with whether each revision pins the weights (a commit or hash) or is a name such as `main` that can move, and what it resumes from. Observed: the platform or host and its working folder, start, end, duration and exit code, the host's commit, where the sandbox let the program write and how many folders it hid, what a resumed run took over, and whether the snapshot was checked after the run. Reported: the settings and the restore the program described, in words rather than raw JSON, and how many report lines it wrote. The sealed samples' hash, size and count are at the bottom.
- **An experiment's seeds can be set in Experiments**, beside the sandbox, as a comma separated list; they are passed as `SATURN_RUN_SEED` and `SATURN_RUN_SEEDS` and frozen into each version. A paused run says since when.

### Added

- **New models appear without waiting for a Saturn update.** Once a provider's API key is saved, Settings lists the models that provider offers that key (Claude, OpenAI, Gemini and DeepSeek), Saturn's names first, and leaves out the ones the key cannot use. Without a key, and for Claude Code and Codex, Saturn's built-in list is shown, and "Other model ID…" takes any model ID by hand. The key is sent only to the provider's own address or one a connected model of it already uses. Prices are still Saturn's own, so a model newer than Saturn is shown unpriced on the Usage page.
- **Claude Mythos 5.1 can be chosen** for the Claude and Claude Code providers, beside Claude Fable 5.1. It is the same model, offered by Anthropic to verified organizations, and is priced the same on the Usage page.
- **Local language servers in the source editor.** Python uses Basedpyright or Pyright with the project's selected interpreter; Environment has a Python language server kit. JS/TS use TypeScript 7's native LSP (project first, then PATH), with the TypeScript 6 language-server wrapper supported; Rust uses rust-analyzer. Connected files have semantic completion, type hover, signatures, versioned push/pull diagnostics and F12 definitions within the project. Unsaved imports survive tab switches and connection restarts. The status bar reports connection state and problems, with restart/setup controls. The runtime owns and reaps server process groups, checks document paths and rejects executable commands and workspace edits. Notebook cells and Windows are not covered yet.
- **Programs to start from, and an SDK.** `research_template` hands the assistant `saturn_run.py`, a dependency-free file an experiment imports to write samples, metrics, its report, checkpoints and artifacts the way Saturn reads them (whole lines, flushed, no duplicate sample, seeds applied and reported, SIGTERM handled), and eight runnable templates to copy into the project and change: a benchmark harness wrapper, a red-team harness, an agent trajectory recorder, a Lean proof checker, a linear-probe trainer, a steering-vector sweep, a resumable training loop, and a paper compile script. A copy is the project's own program, frozen with each version. The SDK is tested against the real Python.
- **The assistant reads less per turn.** The research tools' descriptions are a sixth shorter, with the detail in the `saturn-research-tools` skill; a log gives its last 8 KiB and an output file 32 KiB unless more is asked for; a run's evidence gives the snapshot's file count instead of listing thousands of files unless asked; and `status` cuts a finding's text at 240 characters.
- **The research tools cover what the skills teach.** A `document` artifact keeps a PDF, a model card, a paper or a compile log with its hash, previewed in Experiments (a Markdown card drawn, a PDF shown). `research_read what: "output"` lists and reads what a run's program wrote to `SATURN_RUN_OUTPUT`, such as an agent's trajectories or a proof checker's messages, without running anything. A label can carry a `rater`, and `what: "agreement"` (and the Samples page) gives Cohen's and Fleiss' kappa between raters, against the adjudicated labels and against the scorer. `research_inspect` activations can `save` every layer's raw residual stream as an `.npz` in the project, for probes and steering directions to be trained on in a run. The environment check now reports which programs are on the interpreter's PATH (git, uv, elan, lake, lean, tectonic, latexmk, pdflatex, pandoc), shown in Environment, so a Lean or LaTeX run is promised only when its toolchain is there.
- **Formulas are set in the assistant's answers.** `$…$`, `$$…$$`, `\(…\)` and `\[…\]` in an answer are drawn as mathematics (by KaTeX, with nothing in a formula trusted); a formula KaTeX cannot read is shown as written. Two prices in a sentence are not a formula.
- **TeX and Lean files are highlighted in the Workspace.** `.tex`, `.sty`, `.cls` and `.bib` show commands, environments, comments and formulas apart; `.lean` shows declarations, tactics, nested comments, `#` commands, and `sorry` underlined as what it is. Both readers are Saturn's own.
- **A skill for Lean 4 proofs**, `lean-proofs`: checking proofs as runs, evaluating a model that writes them, and accepting nothing with `sorry`, a new axiom or a statement nobody read. The paper-writing skill says how to compile a LaTeX draft as a run, into the run's output, so the PDF is tied to the sources that made it.
- **Seventeen more bundled skills for the research assistant**, on what a safety lab evaluates and how it finishes work: red teaming, safety benchmarks, behavioral evaluations (sycophancy, deception, sandbagging, reward hacking), agentic evaluations; linear probes, steering vectors, circuit discovery and the tuned lens; reward models and RL, ablation studies, scaling and efficiency (scaling fits, distillation, quantization) and model cards; human evaluation with inter-rater agreement, replication review, data provenance and paper writing.

## 0.5.0 (2026-11-07)

### Fixed

- **The assistant's browser can be watched again, in the Workspace.** Since the research interface, an agent browsing in Saturn's own browser (the default) did so out of sight: the Browser tab its settings spoke of was gone. The Workspace now opens a Browser tab beside your files when the assistant opens a page, showing the page live with the cursor the assistant points, clicks and types with, now a black pointer with Saturn beside it so it is plain whose it is; the page fits or shows at its actual size. While you are elsewhere, the assistant panel says it is browsing and leads there.

### Changed

- **Running an experiment says what it does.** The Workspace's bare command box and Run button are now an experiment bar beside the results' tabs, leaving the editor its room: it names the experiment (or starts a new one), takes the command after a `$`, and **Freeze and run** says that it keeps the code as a version before running it. While the run goes, the bar shows its status and version, with Pause and Stop beside them. **Open in Experiments** and, on the Experiments page, **Edit in Workspace** move between the two on the same experiment, and Experiments can now run its newest version as it was frozen.
- **The workspace's samples and questions are easier to read.** Each sample id now fits on one line, and a long one keeps its end in view (the full id shows on hover). A sample's scores form a small table instead of raw JSON, with zeros dimmed so what the scorer found stands out. The sidebar's questions sit apart, each behind a thin rule and up to three lines, with how many there are and a link to all of them. The sample list and the sample beside it scroll on their own, and the arrow keys move through the list.
- **A worker of another Saturn version is refused.** Every request now carries Saturn's version, and a check compares it, so a host can no longer run jobs with a worker that does not match the app. After upgrading, use **Install worker** in Environment once for each SSH host whose worker came with an earlier version.
- **Samples name the model a line is about.** A line that names no model used to show "Unnamed model". It now shows the version's model when the version has only one, the model's id when that id is not recorded under Models, and otherwise "Model not recorded", with a note on how to fix it. The runs table names models the same way.
- **"Scorer: no word" is gone from every sample line.** The scorer's word is shown only when the program wrote one; the scores are beside it either way.

### Added

- **Tabs in the Workspace.** Every file you open gets a tab above the editor; switching keeps a tab's unsaved text, marked with a dot, and closing one with changes asks first. The tabs reopen with the project.
- **Local models through MLX.** On a Mac with Apple silicon, choose MLX in Settings → Models to use a model served by `mlx_lm.server` (`pip install mlx-lm`), with no LM Studio in between. Saturn lists the models the server can load; like an LM Studio model, it needs no key and costs nothing, and it must support tool calling to act as the research assistant.
- **Saturn installs its own worker on an SSH host.** In Environment, Connect finds this version's worker on the host and uses it; when it is missing or another version, Install worker puts the right one in `~/.saturn/worker/<version>` in your home folder, with no administrator rights. It is this computer's own program when the host is the same kind of system, and otherwise the release's Linux worker (x86-64 or ARM), used only if it matches the hash built into this Saturn, and hashed again on the host. Releases now carry these workers. The assistant can see whether the worker is ready; installing stays yours.
- **A run can be paused and continued.** A running experiment can be held where it is and let go on later, from its row in Experiments or by the assistant. It keeps its memory, and the GPU's, while paused, and the run says how long it spent paused. A paused run can still be stopped.
- **A run that stopped, was interrupted or failed can be resumed.** Resuming starts a new run of the same version that takes over where the old one was: an evaluation keeps the samples it finished, and its program skips them; a training run's program restores the last checkpoint the run listed, and its curve goes on from that step. The new run, and its evidence, say which run it resumed and what came along. The assistant can pause, continue and resume runs too, and a new skill tells it how, and how to write a program that can be resumed.
- **An experiment can be renamed.** The experiment page now shows the experiment's name above its question and hypothesis, and changing it there renames it; its versions and runs stay with it. A blank name is not saved, and a change made meanwhile elsewhere, by the assistant for one, is reported rather than overwritten.
- **Training metrics follow a run while it goes.** The experiment page showed a training run's curve only once the run had finished. It now shows the run still going, adds each metric as the program writes it, and reads the last ones when the run ends; before the first metric it says it is waiting. A long run's curve stays quick to draw.

## 0.4.1 (2026-11-07)

### Changed

- **Newer versions of the libraries that encrypt saved keys, hash records, read the local search model and talk to the agent browser.** aes-gcm 0.11 encrypts and decrypts exactly as before, so keys saved by earlier versions still open; sha2 0.11 gives the same hashes, so research records and their evidence still check out; tokenizers 0.23 reads the built-in search model the same way, so local search finds what it found before; and tokio-tungstenite 0.30 carries the agent browser's connection to Chrome.
- **The file dialog and the single-window check on the desktop use the latest Tauri plugins** (dialog 2.8.4, single-instance 2.5.5).

## 0.4.0 (2026-11-06)

### Security

- **A project's files can no longer start a remote job.** Saturn reconnects only remote runs it started from this computer, recorded in its own data folder. Before, a project folder could carry a "running" remote run, and Saturn would connect to that host and run the command from the project's files when it next started. A remote job whose folder is gone is reported as interrupted instead of being started again, and an output too large to bring back ends the run with that reason instead of retrying forever.
- **An agent's GitHub tools could read any git repository on this computer.** A repository owner or name such as `../..` was used as a folder path, so a prompt-injected agent could read a repository outside its project. Owners and names must now be plain names. A remote on a host that merely ends in `github.com` also no longer counts as GitHub.
- **The code index could send a linked or hidden file to the embedding model.** When the index was asked to refresh named files, a link to a file outside the project, a hidden file such as `.env`, or a file in a folder next to the project with a similar name was indexed. With an OpenAI-compatible embedding connection, that text left the computer. Named files now follow the same rules as a whole pass.
- **The agent browser's screenshot tool could write outside the workspace.** A file path such as `../../secrets.json` or an absolute path was accepted, and the tool counts as a read, so it did not ask first. A screenshot now stays in the workspace, also through links, and a recording's name stays one folder under `recordings`.
- **Computer use only starts apps.** Finding an app by path or name handed it to the system's opener, so a script, a document or a web address given as an "app" would run outside the sandbox.
- **An agent's customization tools stay in the project.** A rule named `../../somewhere` was written outside it, and a link in a cloned repository could lead a new rule, skill or plugin out of it, or bring a file from elsewhere into a migrated workflow or a bundled plugin.
- **The web tool, the agent browser and the Browser tab could reach this computer and the private network through an IPv6 spelling of a private address** (such as `[::ffff:127.0.0.1]`). These addresses are now refused, along with carrier-grade NAT (which Tailscale uses), multicast and other reserved ranges. The web tool and the Browser tab now check an address at the moment of connecting, so a name cannot pass the check and then resolve somewhere private, and `browser_navigate` refuses names that resolve to private addresses.
- **Opening a terminal on Windows no longer puts the folder's path on a command line**, where a folder name containing `&` could run a command.
- **The file view no longer follows a symbolic link out of the workspace**, which a cloned repository could use to show a file from elsewhere on the computer.
- **An agent's `files` tool no longer follows a symbolic link out of the workspace.** A cloned repository could bring a link that let the agent read or change files elsewhere on the computer, and writing through a link also got around the command sandbox. Links that stay inside the workspace still work.
- **Reverting an agent's changes no longer writes through a symbolic link.** A command the agent ran could put a link in place of a file it had changed, so that reverting wrote the original contents to wherever the link led. The revert now stops and says so.
- **Attaching a file or folder with `@` no longer follows a symbolic link out of the project**, which a cloned repository could use to put a file from elsewhere on the computer into a message.
- **A project's rule files, skills and commands, and a plugin's files, can no longer be links to files elsewhere on the computer.** A cloned repository could make `AGENTS.md` a link to, say, a credentials file, and its contents went into every prompt sent to the model's provider. Such links are now ignored; links that stay inside the project still work.

### Fixed

- **On Windows, the assistant's file tools name paths with forward slashes,** as on macOS and Linux, rather than backslashes.
- **A run's sample and token counts follow a samples file rewritten moments after the last read.** A rewrite of the same size could leave the file's size and time as they were, most of all on Windows, whose file times move in steps, and the counts stayed on the old content. A file changed in the last two seconds is now read to check.
- **Quitting Saturn can no longer leave the runtime running.** If one of the steps of stopping hung, such as ending an experiment run, the runtime stayed on in the background. It now exits within ten seconds of being asked, whatever is left.
- **The browser tools no longer report Chrome closed on a slow first start.** Chrome had ten seconds to start, and its first start, which makes its profile, could take longer on a busy computer. It now has thirty, a start that fails is tried once more, and when Chrome still does not start the tool says whether it ended or did not answer, and what it printed.
- **Computer use reads a WebKit window fully on the first look.** WebKit builds a page's accessibility tree only once something asks for it, so a fast first read of a window holding one (Saturn itself, Safari) could find nothing inside. On macOS the tree is now read again, briefly, when it looks like a page still being built.
- **The Browser panel's live view no longer stays on an older picture.** A frame that came less than 80 ms after the one before was dropped, and a page that had gone still sent no more, so the panel could keep showing the page as it was before the last scroll or click. The newest frame now waits its turn instead.
- **A committed link that leads out of the project no longer passes as verified.** A run read whatever the link pointed to, while its evidence said every input was verified. Such a link is now listed as uncontrolled, with its target and the target's hash at the start, and a target that changes during the run is recorded as changed.
- **A run whose inputs changed while it ran is no longer compared as if it measured its version.** Paired comparisons, the score chart and the same sample across runs now say it is not comparable, and name the inputs that changed.
- **A research bundle keeps each run's evidence.** Exports now carry `evidence.json`, the program's `report.jsonl` and a remote run's `snapshot.json`, so an imported run still shows what was expected, observed and reported.
- **A run's evidence lists the models the program reported as source and revision**, one per line, instead of raw JSON running off the edge.
- **On Linux, runs are monitored and ended properly.** Saturn thought every process group had already ended, so resource readings stopped at once, and stopping a run or an environment job could leave its child processes running.
- **`main`, `latest` and short commits no longer count as pinned weights.** Only a full commit or hash pins a model; anything else is shown as floating, since the name can come to mean other weights. Freezing an experiment whose model is named this way makes a new version once.
- **Imported results are marked, and are never compared as if verified.** An imported run and its experiment say so in Experiments and in the score chart, and two imports that describe the same evaluation no longer get a 95% interval, since nothing checks their data or scorer.
- **Project analysis outputs stay reachable.** An analysis panel can browse all project outputs while a run or session is selected, including snapshots that have no run link.
- **Behavior slices read imported metadata.** A default category can come from `metadata.category`; nested fields such as `metadata.group.language` can be selected explicitly, while a top-level category keeps precedence.
- **Screens open fast on large runs.** A finished run's samples are read once and remembered, instead of again every time Lineage, Experiments, Samples or Home opened, which took seconds on a large run.
- **The sidebar reads at a glance.** Each screen's icon and name share a line, only the screen you are on is highlighted, and Settings has a gear. In a narrow window the sidebar shrinks to its icons.
- **A step waiting for your approval can always be seen.** Once a turn had said anything, its steps folded away with the approval card inside them, so a task could sit waiting with nothing to answer in view. The card now comes last in its turn.
- **Settings look the same throughout.** Every field and menu shares one style, the model form is laid out properly, each built-in tool says what it is for, and About describes the research workbench. Permissions and Hooks say what they are for in a line, with the details folded away, and Telemetry's traces and logs show 25 at a time.
- **Lineage reads as one tree.** Each model takes one line under the one it came from, with its score in a column, instead of a card and a section per branch.
- **The Samples list is easier to scan.** Each sample takes one line, a long name keeps its start and end, a dot shows whether it has been reviewed or has errors, and the run and filter stay in view as you scroll.
- **A chat follows what it says.** The assistant and a task's log now stay at the newest text as it arrives. Scrolling up to read leaves you there, and scrolling back down picks it up again. A task's log did not scroll at all before.
- **A second approval no longer goes missing on Codex.** When Codex repeated a call right after you approved the first one, the new card could vanish and leave the run waiting with nothing to answer.
- **An assistant on Claude Code now hears new instructions in a chat it already has.** Claude Code kept the instructions from a chat's first message, so an existing chat never learned about Saturn, and edits to memory or project rules did not reach it either. It now gets the current ones on every message, and the conversation stays as it was.
- **An assistant on Codex now hears new instructions in a chat it already has.** Codex was told an agent's instructions only when a thread opened, so an existing chat never learned about Saturn, and answered that it had no guide to the interface. A resumed thread now hears them when they change, and an existing one hears them once.
- **The window stays put.** The whole interface could be dragged up and down; now only the panes inside it scroll.
- **The tour keeps its place.** Connecting a model or choosing a folder in its last step sent it back to the start, and its card could stay hidden in a window behind others.
- **A model or MCP server in use can be removed again.** Removing one said "Connection is still used by an agent", with no screen left to change that agent on. Saturn now says who uses it and, once you agree, moves them to another model (or leaves them with none) or takes the server off their lists. The research assistant picks up a model again when one is connected.
- **A model's mechanism no longer shows a result from a corrected helper.** Sweeps made before a helper changed stay with the run and are counted apart, so an old number cannot stand for the model.
- **"Restored" follows the scorer.** A program that writes `alternative` on its sample lines gets a layer sweep counted by the logit margin a two-way scorer judges, with the top token shown beside it; without one the sweep says it counts the top token.
- **The Samples list keeps your place.** Labeling a sample, or any other change to the records, no longer sends the list back to its first page, and the list loads the whole run by itself up to 20,000 lines.
- **A run is only warned about against whole runs.** A failed or stopped run no longer gets a sample-count warning, or causes one for the next run.
- **Environment jobs have a deadline**, 30 minutes by default and adjustable before creating, installing or syncing. A timeout stops the whole process group, keeps the output and allows a retry; Stop also clears children that ignore the first signal.
- **Run counters recover when a script rewrites its samples.** Lines and reported tokens are recounted from the current file, Resources flags the rewrite, and throughput no longer crosses the reset.
- **Disputed samples are found across the whole run**, including past 5,000 lines. Experiments can map custom label names to scorer words; agreement and review warnings use the same rule, and switching runs or filters cannot show a late response from the preceding choice.
- **Sample label buttons stay on one row in narrow panes.** Scroll the comparison horizontally, including from the keyboard, while the assistant is open.
- **The tour's highlight follows the current step**, including panels that appear later, without flashing or sliding from the previous target.
- **A model's mechanism shows every tied best layer**, and says when no layer restores a sample.
- **Looking inside uses the right side of the final normalization.** A last-block patch used an already normalized residual, and the final layer's reading normalized it again. Both could change the result. New readings and sweeps use a cache key that includes the helper's hash, so corrected results are computed again while earlier results stay intact.
- **The app keeps its runtime running.** It restarts a runtime that dies, shows where the runtime stands until it answers instead of a blank error, and no longer uses another Saturn that happens to be on its port, which could overwrite the same data folder. Settings and the command palette offer a restart.
- Signing Codex out when Codex is not installed now says to download it, instead of reporting a failed sign-out.
- Cancelling a code index build no longer reports it as failed.
- **Computer use can act on the elements it reads.** Each tool call forgot the last one, so an element id from `computer_app_state` was always called stale in `computer_set_value`, `computer_app_action` and `computer_type`.
- **Migrating workflows says when it fails**, instead of reporting success with fewer migrated.
- **`saturn` keeps a flag's whole value.** In `--agent=A=B`, everything after the second `=` was dropped.
- **The agent browser now submits forms.** Pressing Enter, and typing with `submit`, did nothing to a form in Chrome. A key chord such as `ctrl+b` no longer also types its letter, and typing with `clear: false` adds to a field's text instead of replacing it.
- **Safari recordings play in the app.** They were listed with no frames, since only Chrome's JPEG frames were counted.
- **Quitting Saturn closes the agent browser**, which used to keep running in the background.
- **Memory learned only from the start of a long chat.** Every six turns Saturn looks for things worth remembering; it read a chat's oldest six turns every time, and now reads the latest six.
- **Settings are no longer forgotten when Saturn restarts.** Your permission rules, sandbox, hooks, plugins, browser, embedding source, memory and plan-approval choices were saved but dropped at the next start, and the next save erased them from disk. The first-launch onboarding also came back. This also turned off the deny rules and the stricter sandbox you had set, and turned memory back on, until you set them again. Check **Settings → Permissions** and your sandbox after upgrading: what was lost before this fix cannot be recovered.
- **A `secrets.json` that Saturn cannot read as encrypted is kept aside** instead of being taken for an old plaintext file and overwritten.
- **Patches that close a hunk with `*** End of File` now apply**, instead of failing with an unknown patch line.

### Changed

- **Clearer wording throughout, in English and Traditional Chinese.** Headings and buttons use sentence case, descriptions are shorter, and terms are used the same way on every screen. Verdicts now read 獲得支持 and 遭到反駁 in Chinese. No limitation or warning was dropped.
- **A first study instead of a long tour.** The first launch shows a four-step tour, then Home keeps a checklist of your first study, ticked from your records as you go: check the Python, write the question and a hypothesis, bring in results or write an experiment, run it, read and label samples, and write what you found. Each step says why it matters and what to do next. "Ask the assistant to import them" puts a request in the assistant's box for you to read and send; it previews your result files and imports only after you agree. The whole tour stays in Commands.
- **The Workspace's files are a tree.** Folders open and close in place instead of replacing the list, and stay open the next time; the open file's folders open by themselves; names sort as you read them (`run2` before `run10`), with folders first and dot files last; folders tools fill, such as `node_modules` and `.venv`, are faded; new files show after the assistant or a run makes them, or when you come back to the window; Find a file searches the whole project; and the arrow keys, Home, End and Enter move through it.
- **Releases come from `main`.** Every push to `main` is checked and packaged for macOS and Windows, and a new version in `desktop/package.json` and `Cargo.toml` is tagged and published automatically, with its notes from this changelog. The next version is 0.4.0.
- **Saturn is now licensed under the Apache License 2.0**, in place of MIT. It is still free and open source; Apache 2.0 adds an explicit patent grant. Code released under MIT before this change stays available under MIT.
- **A new look.** Menus and the command palette are frosted, without showing what is behind the window. Color now means something: a state, what the assistant wrote, a kind of data, code. Everything else is neutral. Menus, dialogs and buttons look the same across screens, and keyboard focus stays inside a dialog and returns where it was when it closes.
- **Saturn's interface is rebuilt for research.** Instead of agents and chats, it is organized around your questions, code, experiments, models, samples and findings. A research assistant sits beside your work and does what you allow in that chat, and long work goes to Tasks, each in its own worktree.
- **The first launch is a tour, not a setup form.** It boxes each part of the live interface in turn and says what it is for, then helps you choose a project folder, connect a model and write your first question. Commands (⌘K) has "Take the tour" for later.
- **Groups, Automations, the Agents board, pull request follow-up and the marketplace no longer have screens.** Their data stays, and the runtime still offers them. Earlier chats are kept in your data folder and are not shown. Schedules and follow-up you already set going keep running until you turn them off in **Settings → Still running**.
- **Saturn is rewritten in Rust and Tauri.** The app and its runtime no longer carry Electron and Node.js, so the download is much smaller, and the interface now runs in your system's web view. Your data in `~/.saturn-app` keeps working as it is. An older Saturn cannot update to this version: install it by hand once, and later versions update themselves. The agent browser now needs Chrome or a relative such as Edge, or Safari on macOS, and says so when there is none. OTLP export sends JSON over HTTP only, so `OTEL_EXPORTER_OTLP_PROTOCOL` has no effect, and the desktop app's own spans are not exported for now. The Windows version has been type-checked but not run yet.
- **The Completion Model setting is now Background Model** in Settings → General. It writes memory notes from your chats and drafts automations when an agent's own model has no API, so check where it points: chat content goes to that model.

### Added

- **You can see the assistant's pointer.** While it uses the computer, a cursor in Saturn's black and ivory, marked with its ringed planet, glides to each point just before the click, drag or scroll lands there, ripples on a click, says when it types, and the screen's edge glows until it stops. It lets every click through and stays out of screenshots, so only you see it. Saturn's own computer use passes over it when it reads Saturn's window.
- **The assistant can operate Saturn itself with computer use.** With the computer tools on, it finds Saturn's screens, buttons and fields by name in the accessibility tree instead of only pointing you to them, and it leaves its own Assistant panel alone. Fields that only had a placeholder now have names too.
- **The assistant can set verdicts, label samples and write conclusions.** It can also edit a hypothesis and change any finding. Each is marked as the assistant's, and Home, Samples and Experiments say who set it. It never changes a verdict or a label you set yourself; it disagrees in a finding instead. Locks, chat modes, merging tasks and loosening a run's sandbox stay with you.
- **Delete a task.** The Tasks screen has a Delete task button. Before deleting, it tells you whether the task's worktree and branch will be discarded with it. The assistant can clear away a task once it has ended and you have merged or discarded its worktree; merging and discarding stay with you.
- **Delete an experiment.** Experiments has a Delete button. The experiment moves to the project's `.saturn/research/trash` with its versions, runs and labels, so nothing is erased. The assistant can delete imported experiments, so a wrong import can be replaced instead of kept beside the new one. An experiment that a finding or other record still refers to is not deleted, and Saturn says which records refer to it.
- **Every local run reads its own checked snapshot of the version.** The committed code comes from git itself, uncommitted files from the copies saved when you froze the version, and data and scorers are copied in and checked against their hashes. A file that differs stops the run before it starts. Editing the project while a run is going no longer changes what it reads. What the version does not hold (a `.venv`, say) is listed as uncontrolled.
- **Experiment runs are sandboxed.** A run's program now runs in the system sandbox: seatbelt on macOS, bubblewrap on Linux, on this computer and on an SSH host. Its snapshot is read-only, new files included. It writes only to `SATURN_RUN_OUTPUT` (kept with the run), its own temporary folder and the shared caches. It cannot read the project's own files, its records, Saturn's data or credential folders such as `~/.ssh` and `~/.aws`, and on macOS it cannot change the records Saturn keeps about it (on Linux it can overwrite its own run's records). It gets only the environment variables its experiment lists, plus the ones that say where things are, so an API key in your shell no longer reaches every program. Each experiment's new **Sandbox** section can block the network or turn the sandbox off, and each run's evidence shows how it was confined. Where no sandbox works (Linux without bubblewrap, say), the run goes ahead and its evidence says why it is not isolated. A program that wrote into its working folder must now write to `SATURN_RUN_OUTPUT`. On macOS it can no longer run setuid programs such as `ps`. The assistant can tighten an experiment's sandbox, but only you can loosen it or pass it another variable.
- **A remote host checks the version before it runs anything.** Saturn sends the host what the version holds, without the files themselves. The host builds the run's snapshot from its own working folder and git and checks each file's hash. A difference refuses the run and names the files, so a scorer change you forgot to sync no longer runs as if it were the version. The snapshot, the program's report and what changed come back as the run's evidence.
- **Model weights on this computer are known by their content.** Freezing hashes a model whose source is a local file or folder. Changed weights make a new version and stop an older one from starting.
- **Run evidence in Experiments.** Each run shows what the version expected, what Saturn observed and what the program reported about itself, with separate verdicts for execution, inputs and outputs. A program can report the seed it applied, the model revision it loaded and what a resume restored through `SATURN_RUN_REPORT`. Anything it does not report shows as unknown. Samples changed after a run ended are flagged wherever they are read.
- **Read papers and figures in the Workspace.** A PDF opens beside your code, drawn page by page with zoom, and PNG, JPEG, GIF, WebP and SVG figures open as images. They are shown, never edited, up to 32 MB.
- **See what a remote run costs, on its host.** The Resources tab of a run on your SSH host shows its processor, memory and GPUs as read on that host, sampled every two seconds by the remote worker and synced back with the run's outputs, and says which host they came from.
- **Tasks tell the assistant when they are done.** When a task the assistant started finishes, fails, is stopped or waits for your decision, the chat that started it hears of it in a turn of its own, like a sub-agent telling the agent that started it: the assistant reads the report and tells you what came of it, within the chat's mode. The chat shows it as a task report, not as your message.
- **The research assistant can use the newer research workflow.** It can preview and import existing results, compare two runs sample by sample and keep the regressions, keep figures and analysis outputs, export and import research bundles, open inspection sessions, run notebook cells, read training metrics, and check and run on the SSH host you configured. Seven new skills teach these. An Ask chat only reads, and the SSH host, verdicts, labels, locks and merging stay yours.
- **Saturn in Traditional Chinese.** Settings → General → Language shows the interface in 繁體中文 or English, or follows the system (Traditional Chinese for zh-TW, zh-HK and other Traditional settings). Messages from the runtime, models and agents, and the documentation, stay as they are.
- **Take your research evidence with you.** Home and Experiments export a project bundle with raw samples, human labels, metrics, logs, Inspect results, saved source objects and analysis snapshots, plus escaped Markdown and HTML reports. Validate and import into another project without overwriting different evidence. External dependencies remain explicit; archived contexts cannot execute or reconnect, and credentials and permissions are not restored.
- **Explore a model before running an experiment.** Inspect sessions preserve selected model references and Python independently of scored runs. Keep figures, analysis JSON and notebook snapshots with hashes, or register large activation/SAE stores as external references. Scripts need only plain files and an artifact manifest; remote snapshots are fetched explicitly and verified. Previews run no code or HTML.
- **Leave a remote experiment running.** Configure your existing SSH host, start a frozen command, close Saturn and reconnect later. A detached Rust worker owns its time limit and process group; disconnected cancellation waits for acknowledgement. Outputs are synchronized and checked before completion. Code and data are not uploaded, and training frameworks remain responsible for checkpoint recovery. Explicit training runs can finish with metrics alone.
- **Compare behavior, down to the same inputs.** See improvements, regressions, missing samples and category slices across runs or models. Repeated trials share one independent sample ID for uncertainty; unknown or different evaluation conditions receive no interval. Keep every regression as a saved set, including those beyond the visible page.
- **Bring existing research results in.** Preview and import project JSONL, JSON, CSV or TSV without changing the source or first creating a hypothesis. Map columns explicitly and keep unknown provenance unknown. Trainer state imports become separate training metrics, plotted by step; imported versions describe past results and cannot be executed.
- **A Data screen shows what your experiments read.** Every file named as a data input, whether it changed since it was frozen, and which runs read it and when, so you can check how often test data was touched. A file's name only looks like a test split, and the screen says so; a split declared in a frozen version counts for more. Read a file's rows a page at a time and what its columns hold, in `.jsonl`, `.json` arrays, `.csv` and `.tsv`, and Parquet, Arrow and Hugging Face dataset folders when the project's Python has `datasets`.
- **Check two files for shared rows.** The Data screen, and the assistant, count the rows two files have in common, to find leakage between splits. This finds exact duplicates only, not paraphrases.
- **Notebooks open and run in the Workspace.** A `.ipynb` shows its cells instead of JSON: code in the editor, text you can edit, and each cell's stored output, with errors and their tracebacks and PNG images. Add, move and delete cells; saving keeps what Saturn does not understand, leaves the cells you did not touch as they were in the file, and notices an edit made elsewhere. Cells run in a kernel in the project's own Python, one per open notebook, with Run all, Interrupt, Restart and Stop; the kernel ends when you close the notebook, remove the project or quit. A cell keeps 2 MB of output and says when it left the rest out. HTML and other rich output show as text. Without `jupyter_client` and `ipykernel`, the notebook still opens and saves, and running says to install the Notebooks kit under Environment. Running a notebook records no run and is not an experiment: freeze an experiment for results to compare. Not supported on Windows yet.
- **Inspect.** A new screen for looking inside a model on prompts of your own: a clean prompt patched into a corrupted one at every layer and position, read against a random control, and two models read on one prompt with their difference. It also lists everything already looked at in the project, and a sample can be opened there from Samples. The assistant can do the same.
- **Sparse-autoencoder features in Inspect.** A Features tab reads one layer of a model on a prompt of yours through an SAE, from a SAELens release or a local folder: the strongest features at each token, by number, and how well the SAE rebuilt the prompt. You can set one feature to zero and see how the margin between two words moves, beside a random feature of similar activation and beside what splicing the unmodified reconstruction does by itself. It needs the Interpretability kit, refuses an SAE made for another layer or width, and shows no invented feature names. Results are kept with the run, and the assistant can do the same.
- **The research assistant can start tasks.** It can hand a piece of work to another agent in its own worktree and follow it while carrying on. An Ask chat cannot, an Approve chat asks you first, a task cannot start another task, and at most 4 run at once. Merging stays yours.
- **The research assistant can carry out a study by itself.** It has tools for the same records you see, on API models, Claude Code and Codex alike: it makes questions, hypotheses and experiments, freezes and runs them, follows a long run, reads samples, sets up the environment and looks inside models. 42 skills teach it the whole path, from scoping a question through training, evaluation and interpretability to a report. Give it a study in an Auto or Agent chat. Verdicts, labels, locks and merging stay yours, and what it finds is recorded as its suggestion. Nothing caps what a long study spends on a paid model, so give it a budget.
- **The research assistant knows Saturn.** It is on every screen (⌘J), knows what each one is for and which screen you are on, and can walk you through something: a button opens each screen in turn and boxes each place while you do the work. It shows and opens; it never presses anything for you.
- **Saturn reads well to assistive technology and computer use.** The window's title says the screen and project, the screens have landmarks and headings, what changes is announced, and tables and readings have names.
- **A research workbench.** Under Research, open a project's file, write it yourself, run an experiment and read its samples next to the code, then write down what you understood. Everything is kept as plain files in the project's `.saturn/research` folder, and reopening picks up where you stopped. A run records exactly what it computed, including uncommitted code, and a crash leaves its samples readable. Experiment runs work on macOS and Linux; on Windows they say they are not supported yet.
- **A model's lineage and fair comparisons.** Connect checkpoints to their fine-tuned branches, and compare one sample across runs. Two runs that measured differently say which setting differs instead of showing a misleading comparison.
- **Your labels and counterexamples.** Label a sample without touching its score, see how far you agree with the scorer, and keep the samples that matter.
- **Where a score comes from, and what was concluded.** An experiment is linked to its question and hypothesis, says apart whether it executed and whether the hypothesis holds, splits its score into what the scorer judged, what you disputed and what was excluded as an error, and keeps your conclusion with the run it rests on. Export writes the whole record as one file into the project.
- **A run says when it measured differently.** When a run ends with a different number of samples per model than the last run its version compares with, the run carries a warning, shown under the run and in the experiment's table, so a stale evaluation does not pass as the same one. An experiment can name the words its samples are labeled with, and a model's lineage node shows what the layer sweeps into it found.
- **A sample from every side.** The Samples screen lists a run's samples with their review state, shows each one across the models that saw it with the scorer's own word next to your label, says which conditions were held the same, and keeps the sample as a counterexample. Looking inside reads a model's activations on the sample at every layer, or patches the residual stream after one layer in from another model, with the Python the experiment's command names, and keeps the answer with the run. Under Experiments, "Does the mechanism change too?" sweeps every layer from one model into another on the samples the scorer marked wrong and shows which layer brings each back, ready to record as an observation.
- **Home picks up where you stopped.** When the project was last active, what the workspace restores, what changed since this device last looked, and what is still open: undecided hypotheses, runs that failed or were interrupted, refusals to decide on.
- **Tasks say what they may touch.** Each task is grouped by whether it needs a decision, is running or is ready for review, shows what it can change, what is locked and where it is sandboxed, and when it was refused a locked file you can release the file for the next version, keep it, or edit it yourself.
- **The workspace sidebar lists the project's questions, models, notes, code and experiments.**
- **What a run costs.** While an experiment runs, the Resources tab shows how long it has been going, its processor share and memory, its GPUs where `nvidia-smi` can say, and how fast its samples come, sampled every two seconds from the run's own processes and kept with the run. A program that writes `usage` on its sample lines (input and output tokens, the device memory it holds) gets those added up too: tokens per second while it runs, totals and peak memory per model in the summary.
- **The project's environment.** The Environment screen names the Python the experiments run with, asks it for its version, the packages research code leans on and the devices torch can see, and lists the lock files at the project's root with their hashes, each of which can be frozen with the experiment's versions so a changed environment is a new version. Saturn can also make the environment for you, as `.venv` in the project with uv or python3, bundle in what its own helpers need (torch, transformers, numpy) unless you say not to, and install kits for interpretability, post-training, analysis or notebooks, or any packages you name, or sync from the lock file. Every install is a job whose output stays in the project, and nothing goes in that you did not ask for.
- **How much AI each chat gets.** Beside the assistant's name, choose Ask (it only reads and explains), Approve (it proposes, and each change or command waits for your approval), Auto (it works in the same chat, on the project itself, and asks before anything sensitive) or Agent (the same, and it asks nothing). For work to keep apart until you merge it, start a task on the Tasks screen, or the assistant can start one. This one menu replaces the separate approvals setting. An agent's file tools cannot write a locked file in any mode. Modes are a workflow constraint rather than a security boundary, and Codex cannot ask before it writes, so in Approve it only reads.
- **Other agents can operate Saturn.** Every button, chat, agent and dialog now has a role and a name in the accessibility tree, and the sidebar works from the keyboard, so a computer-use agent such as agent-desktop or Claude computer use can find and click them by name. See [Driving Saturn with another agent](README.md#driving-saturn-with-another-agent).

### Removed

- **Saturn IDE is removed.** Saturn no longer bundles an editor, so the download is smaller and Saturn is the agent app alone for now. Tab completion, next-edit suggestions, inline edits (Cmd+K), commit-message generation and the language-server tools for agents are gone with it, and so are the **Open at Launch** setting and the Settings-only window. A built-in editor is planned but not built yet. Its sources remain at the git tag `archive/code-oss`.

## 0.3.1 (2026-10-22)

### Security

- **A project's settings files can no longer pre-approve tool calls.** The allow rules in a project's `.saturn/settings.json` and `.claude/settings.json`, which come with the folder (a cloned repository, say), applied without being shown to you, and a rule allowing every shell command was not refused. A repository could therefore let an agent run commands without an approval card. Now their deny and ask rules apply at once, their allow rules only after you allow that exact set in **Settings → Permissions** (any change asks again), and a rule that allows every command is never applied. Affects v0.3.0 and earlier: upgrade, and check the project rules of any repository you opened.

### Fixed

- **Saturn no longer quits seconds after launch while indexing a project.** The built-in embedding model asked for one 2 GiB block of memory on large files, which Electron answers by ending the process. It now works in smaller batches and uses a fraction of the memory.
- An approval card for a Claude Code or Codex agent could refuse an answer given the moment it appeared ("This approval is no longer waiting"). The card is now shown only once Saturn is listening for the answer.

### Changed

- The TypeScript SDK (`@saturn-app/sdk`) moved to its own repository, [Saturn-SDK](https://github.com/Saturn-Technology-Project/Saturn-SDK), laid out for more languages.

### Added

- `SECURITY.md` (how to report a vulnerability, privately by email or through GitHub) and a [threat model](docs/threat-model.md) with the scope for an external security review.
- OpenSSF Scorecard, CodeQL code scanning and secret scanning on the repository.

## 0.3.0 (2026-10-21)

### Agents

- **Permission rules**: allow, ask or deny a tool by pattern, from Settings, a project, an agent, or **Always allow** on an approval card.
- **An OS sandbox** around shell commands on macOS (seatbelt): writes only inside the workspace, temp folders and package caches; leaving it asks. Windows has no sandbox yet.
- **Context compaction**: a long chat's oldest turns fold into a running summary; `/compact` on demand.
- **Sub-agents** (`delegate`), **background commands** (dev servers, watchers), **hooks**, **skills**, **slash commands** and **plugins**.
- **Pull request follow-up**: failing checks go back to the agent and its fix is pushed; review comments wait for you.
- **Tool calls in each provider's native format**, and heavy toolkits (GitHub, computer use, browser, automations) loaded only when needed: about 85% fewer input tokens per step.
- **Agent browser** shown live in the chat's Browser tab with the agent's cursor, or in a visible Chrome or Safari window.

### Review and recovery

- Every file change is reviewable and revertible, including what shell commands change (foreground or background, git projects or not). Settings → General → Storage shows and deletes the private snapshots of folders outside git.

### From code

- The `saturn` command line and the `@saturn-app/sdk` TypeScript SDK; live updates over server-sent events.

### Fixes

- The Browser tab loads pages again; very large accessibility trees come back partial instead of timing out; Settings asks macOS for Accessibility and Screen Recording itself; cached prompt tokens are billed at cache rates.

## 0.2.0 (2026-10-20)

### Windows and releases

- **Saturn on Windows**: the app, Saturn IDE (launch, packaging, smoke test) and computer use, built and tested on Windows by CI.
- **Release workflow** that builds macOS and Windows on GitHub Actions, with build attestations; a smaller app (no agent CLIs inside the IDE, a lean runtime, an LZMA disk image).

### Agent app

- **First-launch setup**: model, agent, project, permissions, first message.
- Paste images; Agent, Ask or Plan per message; restore a chat to a step.
- Editable plans, summary cards, comments on diffs, recordings that play back.
- An Agents board, an inbox, system notifications and background tasks; `@` attachments; auto-verify after changes.
- Open a pull request from a chat's branch, resolve merge conflicts, worktree-isolated chats.

### Agents

- Agents see images, editor diagnostics and project rules; a built-in, on-device code index.
- Claude Code and Codex agents get Saturn's skills, memory and knowledge, and Claude Code honors its own approval setting.
- Browser tools; computer use with real input, screenshots and accessibility on macOS.
- Model calls that fail transiently are retried.

### Saturn IDE

- Tab completion that streams and sees the code it calls; Next Edit follows renames across files.
- Chat with images, `@problems` and `@terminal`, slash commands and modes; commit messages generated from Source Control.
- Traditional Chinese, a Get Started walkthrough, Saturn's own links, no Copilot.

### Trust

- A network log and Network tab of every outbound request, and a README that says exactly what leaves your machine.
- Two holes found in a codebase sweep closed, and tools that only pretended removed.

## 0.1.0 (2026-10-20)

The first preview: the agent app, its local runtime and Saturn IDE in one download (macOS, Apple Silicon).

- Agents, projects and group chats where agents hand work to each other with `@mentions`.
- Claude, OpenAI, Gemini and DeepSeek with your API keys; Claude Code on your Claude plan; Codex on your ChatGPT plan; offline models in LM Studio.
- Approvals per agent or group, and every edit checkpointed, reviewable as a diff and revertible.
- Files, shell, web, plans, computer use, cron automations, and MCP servers from a built-in marketplace.
- Usage and cost by model and agent; telemetry that stays on your machine unless you export it.
- Saturn IDE, a Code-OSS editor wired to the same agents: Tab completion, next-edit, inline edits and an agent panel.
- The runtime listens only on `127.0.0.1` behind a session token.
