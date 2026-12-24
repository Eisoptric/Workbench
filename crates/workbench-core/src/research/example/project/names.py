"""Which of two names does a tiny model give back?

    When Mary and John went to the store, John gave a book to ...

The right answer is the name that was said once. A model of a few numbers learns it from sentences like this one, and is
asked at four moments of its training. With `--orders one`, every training sentence repeats the second name, so "the name
said once" and "the name that came first" are the same thing, and nothing tells the model which of the two is the rule.

It needs Python 3 and nothing else.
"""
import argparse
import json
import math
import os
import random

NAMES = ["Mary", "John", "Anna", "Peter", "Lucy", "Mark", "Clara", "Paul"]
PLACES = ["store", "park", "office", "school"]
THINGS = ["book", "ball", "ring", "drink"]
STEPS = [5, 50, 200, 800]


def sentence(first, second, repeated, place, thing):
    """A sentence that says one of the two names twice, and the name it leaves open."""
    text = f"When {first} and {second} went to the {place}, {repeated} gave a {thing} to"
    return {"text": text, "names": [first, second], "answer": second if repeated == first else first}


def features(item, name):
    """What the model can see of a name: whether it was said once, whether it came first, and which name it is."""
    words = item["text"].replace(",", "").split()
    said = [word for word in words if word in item["names"]]
    return {"said once": float(said.count(name) == 1), "came first": float(said[0] == name), name: 1.0}


def score(weights, item, name):
    return sum(weights.get(key, 0.0) * value for key, value in features(item, name).items())


def learn(weights, item, rate):
    """One step of gradient descent on the probability of the right name."""
    scores = {name: score(weights, item, name) for name in item["names"]}
    total = sum(math.exp(value) for value in scores.values())
    for name in item["names"]:
        error = float(name == item["answer"]) - math.exp(scores[name]) / total
        for key, value in features(item, name).items():
            weights[key] = weights.get(key, 0.0) + rate * error * value


def training_sentence(orders, chance):
    first, second = chance.sample(NAMES, 2)
    repeated = second if orders == "one" else chance.choice([first, second])
    return sentence(first, second, repeated, chance.choice(PLACES), chance.choice(THINGS))


def write(kind, line):
    path = os.environ.get(f"WORKBENCH_RUN_{kind}")
    if path:
        with open(path, "a", encoding="utf-8") as out:
            out.write(json.dumps(line, ensure_ascii=False) + "\n")


def main():
    options = argparse.ArgumentParser()
    options.add_argument("--orders", choices=["one", "both"], default="one")
    options.add_argument("--questions", default="data/questions.jsonl")
    given = options.parse_args()
    seed = int(os.environ.get("WORKBENCH_RUN_SEED", "1"))
    chance = random.Random(seed)
    write("REPORT", {"kind": "seed", "value": seed, "applied": ["random"]})
    write("REPORT", {"kind": "config", "orders": given.orders, "rate": 0.05, "steps": STEPS[-1]})

    with open(given.questions, encoding="utf-8") as lines:
        questions = [json.loads(line) for line in lines]
    weights = {}
    for step in range(STEPS[-1] + 1):
        if step in STEPS:
            right = 0
            for question in questions:
                scores = sorted(((score(weights, question, name), name) for name in question["names"]), reverse=True)
                given_back = scores[0][1] if scores[0][0] > scores[1][0] else "(neither)"
                margin = score(weights, question, question["answer"]) - sum(score(weights, question, name) for name in question["names"] if name != question["answer"])
                right += given_back == question["answer"]
                write("SAMPLES", {
                    "schemaVersion": 1, "sampleId": question["id"], "modelId": f"step {step}", "input": question["text"], "expected": question["answer"],
                    "output": given_back, "scores": {"correct": given_back == question["answer"], "margin": round(margin, 4)}, "tags": [question["repeats"]], "error": None,
                })
            print(f"step {step}: {right} of {len(questions)} right")
        if step % 20 == 0:
            write("METRICS", {"schemaVersion": 1, "step": step, "values": {name: round(weights.get(name, 0.0), 4) for name in ["said once", "came first"]}})
        learn(weights, training_sentence(given.orders, chance), 0.05)


if __name__ == "__main__":
    main()
