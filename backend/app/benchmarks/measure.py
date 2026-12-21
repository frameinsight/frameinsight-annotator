"""Blind count grids and interval scoring. Zero is a positive review action."""

from collections import defaultdict

from .match import ratio
from .protocol import require, reviewed, schedule


def cross(a, b, c):
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def edges(p):
    return list(zip(p, p[1:] + p[:1]))


def intersects(a, b, c, d):
    if any(max(a[i], b[i]) < min(c[i], d[i]) or max(c[i], d[i]) < min(a[i], b[i]) for i in range(2)):
        return False
    return cross(a, b, c) * cross(a, b, d) <= 0 and cross(c, d, a) * cross(c, d, b) <= 0


def polygon(p):
    require(
        len(p) >= 3 and len(set(map(tuple, p))) == len(p),
        "Use at least three different vertices per polygon.",
    )
    pairs = edges(p)
    require(abs(sum(a[0] * b[1] - a[1] * b[0] for a, b in pairs)) > 1e-10, "Region has zero area")
    for i, (a, b) in enumerate(pairs):
        for j, (c, d) in enumerate(pairs[:i]):
            if j != i - 1 and (i, j) != (len(p) - 1, 0):
                require(not intersects(a, b, c, d), "Region edges cross. Move a vertex.")


def overlaps(a, b):
    return all(
        min(v[i] for v in a) <= max(v[i] for v in b) and min(v[i] for v in b) <= max(v[i] for v in a)
        for i in (0, 1)
    )


def validate_measure(t, c):
    p = t.protocol
    if p.mode == "state":
        from .intervals import validate_spans

        return validate_spans(t)
    grid = dict(schedule(p, c))
    seen = set()
    for x in t.labels:
        key = x.target, x.requested_us
        require(
            grid.get(x.requested_us) == x.frame and key not in seen,
            "Unexpected or duplicate count observation",
        )
        seen.add(key)
        require(x.end is None and x.direction is None, "Use count observations only")
        if x.status == "observed":
            require(
                x.value in ("free", "held", "occupied")
                if p.preset == "Table availability"
                else type(x.value) == int,
                "Enter a count or an explicit unknown status.",
            )
        else:
            require(x.value is None, "Clear the value for unknowns")
    required = {(target.id, k) for target in p.targets for k, v in grid.items() if reviewed(t, v)}
    require(required and required <= seen, "Finish every reviewed grid cell, including zeros.")


def count_metrics(rows):
    scored = [(a, b) for a, b in rows if a is not None]
    available = [(a, b) for a, b in scored if b is not None]
    numeric = [(a, b) for a, b in available if type(a) == int]
    present = lambda x: x not in (0, "free", "held", None)
    tp = sum(present(a) and present(b) for a, b in scored)
    pos = sum(present(a) for a, b in scored)
    correct = sum(a == b for a, b in scored)
    n = len(scored)
    return dict(
        requested=len(rows),
        eligible=n,
        unknown=len(rows) - n,
        correct=correct,
        exact=ratio(correct, n),
        coverage=ratio(len(available), n),
        abstentions=n - len(available),
        mae=ratio(sum(abs(a - b) for a, b in numeric), len(numeric)),
        presence_precision=ratio(tp, sum(present(b) for a, b in scored)),
        presence_recall=ratio(tp, pos),
        occupied_exact=ratio(sum(present(a) and a == b for a, b in scored), pos),
        occupied=pos,
        false_occupied=sum(not present(a) and present(b) for a, b in scored),
        limited=int(len({a for a, b in scored}) < 2),
    )


def report(t, c, rows):
    p = t.protocol
    if p.mode == "state":
        from .intervals import score

        return score(t, c, rows)
    require(p.mode == "count", "Only benchmark tasks can be scored")
    predictions = {}
    expected = {(x.target, x.requested_us) for x in t.labels if reviewed(t, x.frame)}
    for r in rows:
        key = r["target"], r["at_us"]
        v = r.get("value")
        require(
            key in expected and key not in predictions and "value" in r,
            "Supply one row per requested target and time. Use null to abstain.",
        )
        require(
            v is None
            or (
                v in ("free", "held", "occupied")
                if p.preset == "Table availability"
                else type(v) == int and v >= 0
            ),
            "Invalid count prediction",
        )
        predictions[key] = v
    require(predictions.keys() == expected, "Include every reviewed cell. Use explicit zero or null.")
    groups = defaultdict(list)
    errors = []
    for x in t.labels:
        if not reviewed(t, x.frame):
            continue
        a, b = x.value, predictions[x.target, x.requested_us]
        for k in ("total", "target/" + x.target):
            groups[k].append((a, b))
        if a is not None and b != a:
            errors.append(
                dict(
                    at_us=c["times"][x.frame],
                    result="abstain" if b is None else "wrong",
                    target=x.target,
                    detail=f"{a} → {b}",
                )
            )
    return dict(metrics={k: count_metrics(v) for k, v in groups.items()}, errors=errors)
