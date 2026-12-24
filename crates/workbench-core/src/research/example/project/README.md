# Example study: which name does a small model give back?

A study to look around in, made with the app. A model of a few numbers reads sentences such as "When Mary and John went to
the store, John gave a book to", and gives back one of the two names. Trained on sentences that always repeat the second
name, it learns *where* the right name stands and not *that it was said once*, and longer training does not repair that.

- `names.py` trains the model and asks it `data/questions.jsonl` at four moments. `figure.py` draws Figure 1 from the runs.
- They need Python 3 and nothing else. Open Workspace and press **Freeze and run** to make a run of your own beside the
  ones that came with the study, or change the program first and compare.
- Delete the project whenever you like. It is this folder and nothing more.
