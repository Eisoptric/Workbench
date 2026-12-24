"""Figure 1: how often each model is right on the order of names that one of them never saw in training.

It reads the finished runs named in WORKBENCH_INPUT_RUNS, and writes the figure and its numbers to WORKBENCH_RUN_OUTPUT.
"""
import json
import os

RECORDS = ".workbench/research/runs"
UNSEEN = "first name twice"
LINES = {"both": ("Trained on both orders", "#23407a"), "one": ("Trained on one order", "#a8321f")}


def lines_of(path):
    with open(path, encoding="utf-8") as lines:
        return [json.loads(line) for line in lines if line.strip()]


def main():
    shares = {orders: {} for orders in LINES}
    for run in os.environ["WORKBENCH_INPUT_RUNS"].split(","):
        config = next(line for line in lines_of(f"{RECORDS}/{run}/report.jsonl") if line["kind"] == "config")
        by_step = {}
        for sample in lines_of(f"{RECORDS}/{run}/samples.jsonl"):
            if UNSEEN in sample["tags"]:
                by_step.setdefault(int(sample["modelId"].split()[1]), []).append(sample["scores"]["correct"])
        for step, right in by_step.items():
            shares[config["orders"]].setdefault(step, []).append(sum(right) / len(right))
    means = {orders: {step: sum(values) / len(values) for step, values in sorted(steps.items())} for orders, steps in shares.items()}

    steps = sorted(means["one"])
    across = lambda step: 70 + 330 * steps.index(step) / (len(steps) - 1)
    up = lambda share: 210 - 160 * share
    drawn = ['<rect width="600" height="270" fill="#fff"/>', '<text x="24" y="28" font-size="16" font-weight="600">Right on the order one model never saw</text>']
    for share in (0, 0.5, 1):
        drawn.append(f'<path d="M70,{up(share)}H400" stroke="{"#8a7f6e" if share == 0 else "#e5dfd4"}"/><text x="60" y="{up(share) + 5}" font-size="13" text-anchor="end" fill="#5e5446">{share:.0%}</text>')
    for step in steps:
        drawn.append(f'<text x="{across(step)}" y="232" font-size="13" text-anchor="middle" fill="#5e5446">{step}</text>')
    drawn.append('<text x="235" y="256" font-size="13" text-anchor="middle" fill="#5e5446">Training steps</text>')
    for orders, (name, color) in LINES.items():
        line = " ".join(f"{across(step):.0f},{up(share):.1f}" for step, share in means[orders].items())
        drawn.append(f'<polyline points="{line}" fill="none" stroke="{color}" stroke-width="2"/>')
        drawn += [f'<circle cx="{across(step):.0f}" cy="{up(share):.1f}" r="4" fill="{color}" stroke="#fff" stroke-width="1.5"/>' for step, share in means[orders].items()]
        drawn.append(f'<text x="412" y="{up(means[orders][steps[-1]]) + 5:.1f}" font-size="14">{name}</text>')

    output = os.environ["WORKBENCH_RUN_OUTPUT"]
    with open(f"{output}/right-by-step.svg", "w", encoding="utf-8") as out:
        out.write(f'<svg viewBox="0 0 600 270" xmlns="http://www.w3.org/2000/svg" font-family="Helvetica, Arial, sans-serif" fill="#1f1a14">{"".join(drawn)}</svg>')
    with open(f"{output}/numbers.json", "w", encoding="utf-8") as out:
        json.dump({"unseen order": UNSEEN, "mean share right by step": means, "each run": shares}, out, indent=2)
    print(json.dumps(means))


if __name__ == "__main__":
    main()
