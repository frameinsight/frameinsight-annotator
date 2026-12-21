"""Half-open source spans. Missing periods never bridge state runs."""

from collections import defaultdict

from .match import match, ratio
from .protocol import boundary, require, scoring_windows

VISITS = {"Table sessions", "Visits", "Queue visits"}
STATES = {
    "Stream health": {"healthy", "offline", "frozen", "obstructed", "degraded"},
    "Queue visits": {"served", "abandoned", "departed"},
    "Table sessions": {"party", "seated"},
    "Visits": {"visit"},
    "Opening hours": {"open", "closed"},
}


def validate_spans(t):
    p = t.protocol
    lanes = defaultdict(list)
    for x in t.labels:
        require(x.note != "open", "Confirm or close the final span.")
        require(
            x.value is not None if x.status == "observed" else x.value is None, "Set a value or use unknown"
        )
        if x.status == "observed":
            if p.preset in STATES:
                require(x.value in STATES[p.preset], "Unexpected state")
            if p.preset.startswith("Kitchen"):
                require(type(x.value) == int, "Enter a nonnegative count")
        if p.preset in VISITS:
            require(x.person, "Use anonymous visit IDs")
        else:
            require(not x.person, "This channel only supports one state at a time.")
        lanes[x.target, x.person].append(x)
    for key in p.targets:
        if p.preset not in VISITS:
            lanes[key.id, None]
    for spans in lanes.values():
        end = 0
        for x in sorted(spans, key=lambda x: x.frame):
            require(x.frame >= end, "Intervals overlap in the same channel")
            require(
                any(w.status == "reviewed" and w.start <= x.frame and x.end <= w.end for w in t.windows),
                "Split intervals at review gaps",
            )
            end = x.end
        if p.preset not in VISITS:
            require(
                sum(x.end - x.frame for x in spans)
                == sum(w.end - w.start for w in t.windows if w.status == "reviewed"),
                "Close each final interval explicitly. Mark gaps as unknown.",
            )


def duration(spans):
    return sum(b - a for a, b in spans)


def union(spans, grace=0):
    out = []
    for a, b in sorted(spans):
        if out and a <= out[-1][1] + grace:
            out[-1] = (out[-1][0], max(b, out[-1][1]))
        else:
            out.append((a, b))
    return out


def summarize(rows, exposure):
    occupied = union([(a, b) for a, b, v in rows if type(v) == int and v > 0])
    empty = union([(a, b) for a, b, v in rows if v == 0])
    staffed = duration(occupied)
    unstaffed = duration(empty)
    return dict(
        staffed_s=staffed / 1e6,
        unstaffed_s=unstaffed / 1e6,
        unknown_s=(exposure - staffed - unstaffed) / 1e6,
        longest_empty_s=max((b - a for a, b in empty), default=0) / 1e6,
    )


def score(t, c, rows):
    p = t.protocol
    windows = scoring_windows(t, c)
    exposure = sum(b - a for _, a, b in windows)
    metrics = {}
    errors = []
    predicted = defaultdict(list)
    actual = defaultdict(list)
    for x in rows:
        a, b, v = x["at_us"], x.get("end_us"), x.get("value")
        require(
            type(b) == int and a < b and any(start <= a < b <= end for _, start, end in windows),
            "Prediction crosses a coverage gap",
        )
        require(
            "value" in x and (v is None or type(v) == int and v >= 0 or type(v) == str and len(v) <= 80),
            "Invalid state",
        )
        if v is not None and p.preset in STATES:
            require(v in STATES[p.preset], "Invalid predicted state")
        if v is not None and p.preset.startswith("Kitchen"):
            require(type(v) == int, "Expected a staff count")
        predicted[x["target"]].append((a, b, v))
    for x in t.labels:
        require(x.note != "open", "Confirm or close the final span.")
        actual[x.target].append(
            (c["times"][x.frame], boundary(c, x.end), x.value, x.partial_start or x.partial_end)
        )
    for target in p.targets:
        key = target.id
        truth = sorted(actual[key], key=lambda x: x[0])
        guesses = sorted(predicted[key], key=lambda x: x[0])
        values = [(a, b, v) for a, b, v, _ in truth]
        m = metrics["target/" + key] = {}
        if p.preset in VISITS:
            full = [(a, b, v) for a, b, v, partial in truth if not partial and v is not None]
            m.update(
                complete=len(full),
                partial=sum(x[3] for x in truth),
                abandoned=sum(v == "abandoned" for a, b, v in full),
            )
            if p.preset == "Table sessions":
                party = [
                    span
                    for _, start, end in windows
                    for span in union(
                        [(a, b) for a, b, v in values if v == "party" and start <= a < b <= end],
                        p.grace_s * 1000000,
                    )
                ]
                occupied = duration(union([(a, b) for a, b, v in values if v in ("seated", "party")]))
                m.update(turns=len(party), occupied_s=occupied / 1e6, utilization=ratio(occupied, exposure))

            def marks(data):
                return [
                    dict(at_us=a, id=str(i), duration=b - a)
                    for i, (a, b, v) in enumerate(data)
                    if v is not None
                ]

            pairs = []
            for _, start, end in windows:
                for value in {v for _, _, v in full + guesses}:

                    def select(data):
                        return marks([r for r in data if r[2] == value and start <= r[0] < end])

                    pairs.extend(match(select(full), select(guesses)))
            m.update(
                matched=len(pairs),
                unmatched=len(full) - len(pairs),
                extra=sum(v is not None for a, b, v in guesses) - len(pairs),
                coverage=ratio(len(pairs), len(full)),
                duration_mae_s=ratio(
                    sum(abs(x["duration"] - y["duration"]) for x, y in pairs) / 1e6, len(pairs)
                ),
            )
            continue
        require(all(a[1] <= b[0] for a, b in zip(guesses, guesses[1:])), "Overlapping predictions")
        total = covered = good = cost = numeric = 0
        j = 0
        for a, b, v in values:
            if v is None:
                continue
            total += b - a
            while j < len(guesses) and guesses[j][1] <= a:
                j += 1
            k = j
            overlap = 0
            while k < len(guesses) and guesses[k][0] < b:
                x, y, w = guesses[k]
                k += 1
                if w is None:
                    continue
                d = min(b, y) - max(a, x)
                covered += d
                overlap += d
                if v == w:
                    good += d
                else:
                    errors.append(dict(at_us=max(a, x), target=key, result="wrong", detail=f"{v} → {w}"))
                if type(v) == type(w) == int:
                    numeric += d
                    cost += d * abs(v - w)
            if overlap < b - a:
                errors.append(dict(at_us=a, target=key, result="incomplete"))
        m.update(
            observed_s=total / 1e6,
            coverage=ratio(covered, total),
            exact=ratio(good, total),
            time_weighted_mae=ratio(cost, numeric),
        )
        if p.preset.startswith("Kitchen"):
            m.update(summarize(values, exposure))
        if p.preset == "Opening hours":
            human = [(a, b) for a, b, v in values if v == "open"]
            model = [(a, b) for a, b, v in guesses if v == "open"]
            m["monitoring_coverage"] = ratio(total, boundary(c, p.end) - boundary(c, p.start))
            if (
                human
                and model
                and total == exposure
                and len(windows) == 1
                and p.start == 0
                and p.end == len(c["times"])
                and not any(x[3] for x in truth)
            ):
                m.update(
                    first_error_minutes=(model[0][0] - human[0][0]) / 6e7,
                    last_error_minutes=(model[-1][1] - human[-1][1]) / 6e7,
                )
        if p.preset == "Stream health":
            incidents = [r for r in values if r[2] not in ("healthy", None)]
            observed = union([(a, b) for a, b, v in values if v is not None])
            alerts = [
                (max(a, x), min(b, y), v)
                for a, b, v in guesses
                if v not in ("healthy", None)
                for x, y in observed
                if x < b and y > a
            ]

            def hits(a, b, v):
                return [
                    (i, min(y, b) - max(x, a))
                    for i, (x, y, w) in enumerate(alerts)
                    if v == w and x < b and y > a
                ]

            groups = [hits(*r) for r in incidents]
            used = {i for g in groups for i, _ in g}
            intersection = sum(d for g in groups for _, d in g)
            m.update(
                missed=sum(not g for g in groups),
                false_per_hour=ratio((len(alerts) - len(used)) * 3.6e9, total),
                iou=ratio(intersection, sum(b - a for a, b, v in incidents + alerts) - intersection),
            )
    return dict(metrics=metrics, errors=errors, exposure_us=exposure)
