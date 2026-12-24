---
name: gputw-machines
description: Rent a GPU on GPUtw for a run this computer cannot do, make it the remote host, and stop it afterwards. Read before renting any machine.
---
# GPUtw machines

`research_compute` rents a GPU machine on GPUtw with the person's own account and makes it the project's remote host,
so `remote-runs` can run a frozen version there. It costs the person money by the hour.

## What is the person's
- The GPUtw account, its balance, and the API key, which they add in Environment → Remote execution → GPUtw. The key
  stays in the app: never ask for it in chat, and never put it in a file, a command or a notebook. When the tool says
  there is no key, ask them to add one.
- Their SSH key, which only they can add, in the GPUtw dashboard under SSH keys.
- Every machine they rented themselves. The tool names only the machines the app rented for this project.

## Before renting
1. Estimate the run first (`compute-budget`): hours × the hourly price. Run a short smoke test here when you can
   (`training-smoke-test`), so the estimate is a measurement.
2. `research_compute { action: "offers" }` lists GPU models with their hourly price and free GPUs. Pick the cheapest
   model with enough memory. Then `offers` with its `catalogId` lists the machines free now, each with a `nodeId`.
3. `research_compute { action: "templates" }` lists images. Take a PyTorch one unless the run needs something else.
4. Say, in the message before you rent: which GPU, the price per hour, the timer, the total you expect, and why this
   machine. Then `research_compute { action: "create", nodeId, templateId, autoStopHours, name }`.
   - `autoStopHours` is your estimate and half again, at most 24. GPUtw stops the machine when it ends, and its
     `/workspace` is lost then.
   - The person approves every rental, in every mode. A refusal stands: do not rent another one in its place.

## Bringing it up
1. `research_compute { action: "status", instanceId }` until `status` is `RUNNING`. It is `DEPLOYING` first, often for a
   few minutes; ask again after a pause, not in a tight loop. `FAILED`: read the status, `delete` it, and tell the person
   before you rent again.
2. The person signs in once through GPUtw's gateway, so it is in their known_hosts with their key:
   `ssh -p 2222 pod-<instanceId>@ssh.gputw.ai`. `connect` gives that command. Never turn off host key checks.
3. `research_compute { action: "connect", instanceId, workdir }` makes the machine the project's remote host
   (`workdir` such as `/workspace/<project>`) and looks for the app's worker. When it is `missing`,
   `research_remote { action: "install" }` puts it there: you may on a machine the app rented, never on the person's
   own host. `unsupported`, or a `source` of `null`, means this build cannot install it: tell the person.
4. Put the code there at the frozen commit. The host checks every file the version holds. From the project's folder:
   - `git bundle create <scratch>/project.bundle HEAD`, copy it with `scp -P 2222 … pod-<instanceId>@ssh.gputw.ai:/workspace/`,
     then `git clone /workspace/project.bundle <workdir>` and `git checkout <commit>` there over `ssh -p 2222`.
   - Copy each uncommitted file and declared input the version names, so their hashes match.
   - Make the Python there (`python3 -m venv .venv`, then the pinned requirements) and name it by absolute path in
     the command, since remote commands run with the system `PATH`.
   This setting up is yours only on a machine the app rented.
5. `research_remote { action: "check" }`, then freeze and start as `remote-runs` says.

## Afterwards
- Outputs stream back through the worker while the run goes on. Anything left only in `/workspace` is lost when the
  machine stops.
- When the run ends, or fails and you will not retry within the hour: `research_compute { action: "stop", instanceId }`.
  That ends its billing. `delete` it when it will not be restarted.
- Before you end a turn, `research_compute { action: "list" }`. Say which machines are still running, their price per
  hour and when their timers end. Never leave one running without saying so.
- In a finding, say where it ran: GPUtw, the GPU, the instance id. `what: "evidence"` shows `executor: "ssh"`.
