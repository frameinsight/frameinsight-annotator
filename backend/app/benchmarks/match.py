"""One-to-one ordered matching. No frame rate assumptions or greedy reuse."""

from bisect import bisect_left, bisect_right
from collections import defaultdict


def ratio(n, d):
    return n / d if d else None


def totals(actual, predicted, matched):
    return dict(
        actual=actual,
        predicted=predicted,
        matched=matched,
        missed=actual - matched,
        extra=predicted - matched,
        precision=ratio(matched, predicted),
        recall=ratio(matched, actual),
        f1=ratio(2 * matched, predicted + actual),
    )


def match(truth, predictions, tolerance=2_000_000):
    """Absolute distance has an optimal noncrossing solution. Keep the best
    prefix for every earlier prediction using a Fenwick tree. Defer writes
    for one truth row so simultaneous events can each be used only once.
    """
    key = lambda e: (e["at_us"], e["id"])
    left, right = sorted(truth, key=key), sorted(predictions, key=key)
    times = [r["at_us"] for r in right]
    tree = [0] * (len(times) + 1)
    nodes = [(0, 0, "", "", 0, 0, 0)]

    def best(i):
        winner = 0
        while i:
            if nodes[tree[i]][:4] < nodes[winner][:4]:
                winner = tree[i]
            i -= i & -i
        return winner

    for i, a in enumerate(left):
        pending = []
        t = a["at_us"]
        for j in range(bisect_left(times, t - tolerance), bisect_right(times, t + tolerance)):
            if len(nodes) > 1_000_000:
                raise ValueError("Too many simultaneous events. Use shorter review windows.")
            prev = best(j)
            n, cost = nodes[prev][:2]
            nodes.append((n - 1, cost + abs(t - times[j]), a["id"], right[j]["id"], prev, i, j))
            pending.append((j + 1, len(nodes) - 1))
        for j, node in pending:
            while j < len(tree):
                if nodes[node][:4] < nodes[tree[j]][:4]:
                    tree[j] = node
                j += j & -j
    pairs = []
    index = best(len(times))
    while index:
        index, i, j = nodes[index][4:]
        pairs.append((left[i], right[j]))
    return pairs[::-1]


def events(truth, predictions, windows):
    """Windows are half open. The caller checks media and target membership."""
    grouped = defaultdict(lambda: [[], []])
    seen = set()
    exposure = 0
    last_clip, last_end = None, 0
    for clip, start, end in sorted(windows):
        if start >= end or (seen and clip == last_clip and start < last_end):
            raise ValueError("Review windows must be disjoint and nonempty")
        seen.add(clip)
        last_clip, last_end = clip, end
        exposure += end - start
    excluded = [0, 0]
    for layer, rows in enumerate((truth, predictions)):
        ids = set()
        for e in rows:
            clip = e.get("clip", "")
            if (clip, e["id"]) in ids:
                raise ValueError("Repeated event ID")
            ids.add((clip, e["id"]))
            if e["direction"] not in ("IN", "OUT"):
                raise ValueError("Resolve uncertain crossings first")
            for c, start, end in windows:
                if clip == c and start <= e["at_us"] < end:
                    grouped[clip, start, e["target"], e["direction"]][layer].append(e)
                    break
            else:
                excluded[layer] += 1
    by = defaultdict(lambda: [0, 0, 0])
    details = []
    for (clip, start, target, side), (a, b) in sorted(grouped.items()):
        pairs = match(a, b)
        for group in ["total", side, "clip/" + clip, "target/" + target, "clip/" + clip + "/" + side]:
            by[group][0] += len(a)
            by[group][1] += len(b)
            by[group][2] += len(pairs)
        used = set()
        for x, y in pairs:
            used.update([(0, x["id"]), (1, y["id"])])
            details.append(dict(**x, result="matched", prediction=y["id"], delta_us=y["at_us"] - x["at_us"]))
        for layer, rows in enumerate((a, b)):
            for x in rows:
                if (layer, x["id"]) not in used:
                    details.append(dict(**x, result="extra" if layer else "missed"))
    for key in ["total", "IN", "OUT"] + ["clip/" + c for c in seen]:
        by[key]
    return dict(
        metrics={k: totals(*v) for k, v in by.items()},
        exposure_us=exposure,
        excluded=excluded,
        errors=sorted(details, key=lambda e: (e["at_us"], e["id"])),
    )
