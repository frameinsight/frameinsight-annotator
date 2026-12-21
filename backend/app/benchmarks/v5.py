"""Lead-only offline regression. Reads the supplied validation manifest and JSON, never kit scripts."""

import argparse
import csv
import json
from collections import Counter, defaultdict
from pathlib import Path
from zipfile import ZipFile

from ..video import sha256
from .match import match, totals
from .protocol import require


def csv_rows(path):
    with path.open(encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def pct(n, d):
    return None if not d else round(n * 100 / d, 3)


def evaluate(root, kit, predictions, aliases):
    with ZipFile(kit) as z:
        require(z.getinfo("schedule.json").file_size < 16 * 1024**2, "Invalid schedule")
        schedule = json.loads(z.read("schedule.json"))
    entries = csv_rows(root / "manifest.csv")
    require(
        len(entries) == len(schedule) and {r["video"] for r in entries} == set(schedule),
        "Not the scheduled validation manifest",
    )
    data = {}
    with predictions.open() as f:
        for line in f:
            row = json.loads(line)
            require(
                row["clip"] in schedule and row["clip"] not in data, "Unexpected clip or duplicate prediction"
            )
            data[row["clip"]] = row["output"]
    require(set(data) == set(schedule), "Incomplete predictions")
    counts, doors = defaultdict(list), defaultdict(Counter)
    excluded = Counter()
    for row in entries:
        name, cam, task = row["video"], row["camera"], row["task"]
        spec = schedule[name]
        path = (root / task / ("camera" + cam) / name).resolve()
        labels = path.with_suffix(".csv")
        require(
            path.is_relative_to(root.resolve())
            and labels.resolve().is_relative_to(root.resolve())
            and row["split"].lower() in ("valid", "validation")
            and sha256(path) == row["sha256"] == spec["sha256"]
            and sha256(labels) == row["label_sha256"],
            "Expected approved validation inputs only",
        )
        truth = csv_rows(labels)
        out = data[name]
        if task == "door":
            ticks = out.get("ticks_processed", out.get("diagnostics", {}).get("ticks"))
            require(ticks == spec["ticks"], "Incomplete 5 Hz schedule")
            for x in out["confirmed"]:
                require(
                    x["direction"] in ["IN", "OUT"] and 0 <= x["t"] <= ticks / 5, "Invalid confirmed crossing"
                )
            for side in ("IN", "OUT"):

                def marks(values):
                    return [dict(at_us=round(float(v) * 1e6), id=str(i)) for i, v in enumerate(values)]

                a = marks(x["timestamp_sec"] for x in truth if x["event"].upper() == side)
                b = marks(x["t"] for x in out["confirmed"] if x["direction"] == side)
                n = len(match(a, b))
                for k in ["door", side, name, "door/" + row["exposure"], name + "/" + side, "door/cam" + cam]:
                    doors[k].update(actual=len(a), predicted=len(b), matched=n)
            continue
        anchors = {x["second"]: x for x in out["anchors"]}
        require(len(anchors) == len(out["anchors"]) == len(spec["anchors"]), "Invalid observation schedule")
        for point in spec["anchors"]:
            x = anchors[point["second"]]
            require(
                x["pts"] == point["pts"] and x.get("missing", False) == point.get("missing", False),
                "Incorrect observation time",
            )
        if task == "zone":
            actual = [
                (
                    int(x["timestamp_sec"]),
                    aliases.get(x["zone_id"].strip().lower(), x["zone_id"].strip()),
                    int(x["people_count"]),
                )
                for x in truth
            ]
        else:
            table = name.split("_")[0]
            people = [x for x in truth if x["table_id"] == table]
            require(people, "Missing primary table")
            actual = [
                (
                    t,
                    table,
                    len(
                        {
                            r["person_id"]
                            for r in people
                            if int(r["sitting_start_sec"]) <= t < int(r["sitting_end_sec"])
                        }
                    ),
                )
                for t in anchors
            ]
        freq = Counter((t, k) for t, k, a in actual)
        for t, k, a in actual:
            if freq[t, k] > 1:
                excluded["duplicate"] += 1
                continue
            if t not in anchors or anchors[t].get("missing"):
                excluded[task] += 1
                continue
            x = anchors[t]
            b = x["zones"].get(k, 0) if task == "zone" else x["seating"][k]
            require(b is None or type(b) is int and b >= 0, "Invalid predicted count")
            for key in [
                "combined",
                task,
                task + "/" + row["exposure"],
                task + "/cam" + cam,
                task + "/cam" + cam + "/" + k,
                name,
            ]:
                counts[key].append((a, b))
    metrics = {}
    for k, rows in counts.items():
        n = len(rows)
        good = sum(a == b for a, b in rows)
        occupied = [(a, b) for a, b in rows if a]
        metrics[k] = dict(
            correct=good,
            scored=n,
            eligible=n,
            unknown=sum(b is None for a, b in rows),
            exact_pct=pct(good, n),
            presence_pct=pct(sum(b is not None and bool(a) == bool(b) for a, b in rows), n),
            occupied_pct=pct(sum(a == b for a, b in occupied), len(occupied)),
            empty=n - len(occupied),
            false_occupied=sum(a == 0 and bool(b) for a, b in rows),
            limited=len(set(a for a, b in rows)) == 1,
        )
    for k, v in doors.items():
        result = totals(**v)
        metrics[k] = {
            a + "_pct" if a in ("precision", "recall", "f1") else a: (
                round(b * 100, 3) if b is not None else None
            )
            if a in ("precision", "recall", "f1")
            else b
            for a, b in result.items()
        }
    return dict(clips=len(entries), excluded=dict(excluded), metrics=metrics)


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    for name in ("valid", "kit", "predictions", "expected", "aliases"):
        cli.add_argument(name, type=Path)
    args = cli.parse_args()
    result = evaluate(args.valid, args.kit, args.predictions, json.loads(args.aliases.read_text()))
    ref = json.loads(args.expected.read_text())
    for k in ["door", "IN", "OUT", "zone", "seating", "combined"]:
        print(k, result["metrics"][k])
    print("Exclusions", result["excluded"])
    differences = [
        (key, field)
        for key, row in ref["metrics"].items()
        for field, value in row.items()
        if result["metrics"].get(key, {}).get(field) != value
    ]
    require(
        not differences and ref["clips"] == result["clips"] and ref["excluded"] == result["excluded"],
        f"Regression difference in {len(differences)} fields",
    )
    print(len(ref["metrics"]), "breakdowns verified")
