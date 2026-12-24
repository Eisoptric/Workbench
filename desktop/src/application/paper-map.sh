# Optional SyncTeX metadata for the main source. Strip all local paths before packaging.
python3 -I - "$PDF" "$ARTIFACTS" <<'PY'
import gzip, json, pathlib, re, sys
pdf = pathlib.Path(sys.argv[1])
source = pdf.with_suffix(".synctex.gz")
if not source.is_file():
    sys.exit(0)
rows = []
page = 0
with gzip.open(source, "rt", errors="replace") as stream:
    for line in stream:
        if line.startswith("{"):
            page = int(line[1:])
        match = re.match(r"x1,(\d+):\d+,(\d+)", line)
        if match and page:
            item = [int(match[1]), page, round(int(match[2]) / 65781.76, 2)]
            if not rows or rows[-1] != item:
                rows.append(item)
            if len(rows) == 50000:
                break
pdf.with_name("positions.json").write_text(json.dumps(rows))
with open(sys.argv[2], "a") as manifest:
    print(json.dumps(dict(kind="json", path="written/positions.json")), file=manifest)
PY
