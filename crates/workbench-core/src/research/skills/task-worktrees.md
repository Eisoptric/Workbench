---
name: task-worktrees
description: How a task's git worktree relates to the project's records, runs and merging. Read when working as a task.
---
# Working as a task

A task runs in its own git worktree and branch. An Auto or Agent chat that is not a task works on the project itself.

## What is where
- **Code**: your edits are in the worktree. The project's checkout does not see them until the person merges.
- **Records**: questions, experiments, runs and findings are in the project's `.workbench/research`, shared with every chat, whichever chat made them. They are visible at once.
- **Freezing and running**: use this chat's folder. A version frozen here holds your worktree's code, and a run happens in the worktree.

## What follows
- Freeze and run from the task, so that a version holds the code you meant.
- A run holds its worktree: the task cannot be discarded while it runs.
- A version records the git commit and every uncommitted and untracked file, so committing is not needed to reproduce. Commit anyway at each milestone, so the person can read the branch as a story.
- Write outputs to `WORKBENCH_RUN_OUTPUT`: a sandboxed run cannot write its worktree. See `checkpoints-and-lineage`.
- What git ignores is not in your worktree: data, weights, the project's `.venv`. Freezing and running from here use the project's, by the same paths, so `.venv/bin/python probe.py` works as an experiment's command. A shell command of yours does not find them: read `what: "environment"` for the interpreter's absolute path, and read data where the project has it.
- End your turn when you wait for long runs. You are told when they end and go on then, and the chat that started you hears of you once you are done.

## Merging
You do not merge. At the end, say what is on the branch, what reaches the project if it is merged, and that results stay either way since records are shared. See `handing-back`.
