"""Compare independent submissions and prepare an editable lead revision."""

from collections import Counter
from random import Random

from .match import events, ratio
from .protocol import Truth, require, reviewed, scoring_windows


def compatible(left, right):
    require(
        left["id"] != right["id"] and left["pid"] == right["pid"] and left["frozen"] and right["frozen"],
        "Choose two frozen submissions in this project",
    )
    a, b = [Truth.model_validate(item["truth"]) for item in (left, right)]
    require(
        a.assignment == b.assignment
        and a.source == b.source
        and a.protocol == b.protocol
        and a.parent == b.parent,
        "Different source, layout or assignment revision",
    )
    return a, b


def compare(a, b, c):
    shared = []
    for _, i, j in scoring_windows(a, c):
        for _, u, v in scoring_windows(b, c):
            if max(i, u) < min(j, v):
                shared.append(("", max(i, u), min(j, v)))
    rows = []
    for key in a.protocol.targets:

        def cells(t):
            return [x for x in t.labels if x.target == key.id and reviewed(t, x.frame)]

        def comparable(x):
            return (
                x.frame,
                x.end,
                x.direction,
                x.requested_us,
                x.status,
                x.value,
                x.person,
                x.role,
                x.partial_start,
                x.partial_end,
            )

        left, right = cells(a), cells(b)
        first, second = [Counter(map(comparable, v)) for v in (left, right)]
        common = sum((first & second).values())
        total = sum((first | second).values())
        row = dict(
            name=key.name,
            target=key.id,
            agree=common,
            disagree=total - common,
            agreement=ratio(common, total),
            left=[x.model_dump() for x in left],
            right=[x.model_dump() for x in right],
        )
        if a.protocol.mode == "event":

            def marks(cells):
                return [
                    dict(id=x.id, target=x.target, at_us=c["times"][x.frame], direction=x.direction)
                    for x in cells
                ]

            row["events"] = events(marks(left), marks(right), shared)["metrics"]["total"]
        rows.append(row)
    return dict(
        shared_us=sum(j - i for _, i, j in shared), coverage_changed=a.windows != b.windows, targets=rows
    )


def draw(seed, start_s, end_s):
    require(
        0 <= start_s < end_s <= 86400 and end_s - start_s >= 3600,
        "Choose at least one hour within the same day",
    )
    rng = Random(seed)
    step = (end_s - start_s) / 6
    return [rng.randint(round(start_s + i * step), round(start_s + (i + 1) * step) - 600) for i in range(6)]
