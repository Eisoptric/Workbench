---
name: colab-notebooks
description: Hand a run to Google Colab as a notebook the person opens and runs, then bring its results back. Read when the person wants to use Colab.
---
# Colab notebooks

Colab offers no supported way for the app to start a runtime in someone's account or to sign in to one over SSH. So
the app cannot rent or connect to Colab: the person runs the notebook, and you prepare it and bring the results back.
For a machine the app can rent and follow, see `gputw-machines`.

## Prepare it
1. Freeze the version first (`freeze-and-run`), so the notebook runs a commit you can name.
2. Write `colab/<name>.ipynb` in the project, with one cell for each step:
   - check the GPU: `!nvidia-smi`;
   - get the code at the frozen commit: clone the project's repository and check out the commit, or unpack a
     `git bundle` the person uploads;
   - install the pinned requirements;
   - run the version's exact command;
   - write the samples as JSONL that an import reads (see `importing-results`), and `environment.json` with
     `pip freeze`, the GPU, and the Python and torch versions;
   - zip the outputs and download them with `google.colab.files.download`.
3. No secrets in the notebook: a token goes into Colab's Secrets panel and is read with
   `google.colab.userdata.get`.
4. Tell the person how to open it. If the project is on GitHub and they pushed the notebook, the link is
   `https://colab.research.google.com/github/<owner>/<repo>/blob/<branch>/colab/<name>.ipynb`. Otherwise they upload
   it at colab.research.google.com. Say which runtime type to choose (GPU, and which one when it matters).

## Bring it back
1. The person puts the downloaded results into the project folder.
2. `research_read` with `what: "import_preview"` on the file, then `research_evidence` with `action: "import"`, as
   `importing-results` says. An import is marked imported and has no interval of its own.
3. In a finding, say it ran on Colab, by the person, outside the app: the app did not see the samples being made, and
   `environment.json` is what the notebook reported.
