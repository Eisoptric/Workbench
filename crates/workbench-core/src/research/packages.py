"""Says which Python this is and every package it has, by name and version. The app runs it with the Python a run is about
to use, in that run's sandbox, just before the run starts. The answer is one JSON object, the last line of the output.
Given a program's name, it also says whether the one the shell finds by it is installed beside this Python."""
import os
import sys

# A script read from standard input has its folder first on the path, where a file named like one of Python's own modules
# would be taken for it.
sys.path = [place for place in sys.path if place and os.path.realpath(place) != os.getcwd()]

import importlib.metadata
import json
import platform
import re
import shutil


def origin(found):
    """Where a package came from when its version alone does not say: a commit, or a folder being edited."""
    try:
        said = json.loads(found.read_text("direct_url.json") or "{}")
    except (OSError, ValueError):
        return None
    commit = (said.get("vcs_info") or {}).get("commit_id")
    if commit:
        return {"commit": commit}
    return {"editable": True} if (said.get("dir_info") or {}).get("editable") else None


def beside(name):
    """Whether the program found by this name lies in the folder of this Python."""
    found = shutil.which(name)
    if not found:
        return False
    here = {os.path.dirname(sys.executable), os.path.dirname(os.path.realpath(sys.executable))}
    return bool({os.path.dirname(found), os.path.dirname(os.path.realpath(found))} & here)


packages = {}
sources = {}
for found in importlib.metadata.distributions():
    try:
        name = found.metadata["Name"]
        version = found.version
    except Exception:  # noqa: BLE001 - a broken package says nothing, and the rest still do
        continue
    if not name or not version:
        continue
    name = re.sub(r"[-_.]+", "-", name).lower()
    # The first one on the path is the one an import finds.
    if name in packages:
        continue
    packages[name] = version
    source = origin(found)
    if source:
        sources[name] = source

print()
print(json.dumps({
    "executable": sys.executable,
    "implementation": platform.python_implementation(),
    "version": platform.python_version(),
    "packages": dict(sorted(packages.items())),
    "from": dict(sorted(sources.items())),
    **({"beside": beside(sys.argv[1])} if len(sys.argv) > 1 else {}),
}))
