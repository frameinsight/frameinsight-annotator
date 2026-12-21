"""Versioned, media-free task definitions. All label positions are source frame indices."""

import hashlib
import json
from bisect import bisect_left
from datetime import datetime
from fractions import Fraction
from statistics import median
from typing import Annotated, Literal
from uuid import uuid4

from pydantic import Field, model_validator

from ..attributes import Key, Name, Strict

Index = Annotated[int, Field(ge=0)]
Coordinate = Annotated[float, Field(ge=0, le=1)]
Point = Annotated[list[Coordinate], Field(min_length=2, max_length=2)]
Digest = Annotated[str, Field(pattern="^[a-f0-9]{64}$")]


def uid():
    return str(uuid4())


def encode(data):
    return json.dumps(
        data, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":")
    ).encode()


def digest(data):
    return hashlib.sha256(encode(data)).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


class Source(Strict):
    sha256: Digest
    file: str = Field(min_length=1, max_length=255, pattern=r"^[^/:\\]+$")
    site: Name
    camera: Name
    session: Name
    start: str = Field(max_length=40)
    timezone: Name
    partition: Literal["validation", "test", "train", "unassigned"]
    origin: Literal["original", "derived", "unknown", "regression"]
    approved: bool = False
    purpose: Literal["representative", "challenge", "practice"] = "representative"
    uncertainty_ms: Index = 0

    @model_validator(mode="after")
    def check(self):
        stamp = datetime.fromisoformat(self.start)
        require(
            stamp.tzinfo is not None
            and self.start.endswith(self.timezone)
            and self.timezone == stamp.strftime("%z")[:3] + ":" + stamp.strftime("%z")[3:],
            "Enter a recording start with an explicit UTC offset such as +05:00.",
        )
        if self.partition == "train":
            require(
                self.approved and self.origin == "original",
                "Training requires an approved new original recording.",
            )
        require(
            self.origin != "regression" or self.partition == "validation",
            "Regression recordings are validation only.",
        )
        return self


class Target(Strict):
    id: Key
    name: Name
    points: list[Point] = Field(default_factory=list, max_length=256)
    reverse: bool = False


class Label(Strict):
    id: Key
    target: Key
    frame: Index
    end: Index | None = None
    direction: Literal["IN", "OUT", "UNSURE"] | None = None
    role: Literal["staff", "customer", "unknown"] = "unknown"
    group: Key | None = None
    track: Key | None = None
    status: Literal["observed", "unknown", "missing", "not visible"] = "observed"
    value: Index | Name | None = None
    requested_us: Index | None = None
    person: Key | None = None
    partial_start: bool = False
    partial_end: bool = False
    note: str = Field(default="", max_length=300)


class Window(Strict):
    start: Index
    end: Index
    status: Literal["reviewed", "excluded", "missing", "unreviewed"]
    reason: str = Field(default="", max_length=300)


class Protocol(Strict):
    id: Key
    version: int = Field(default=1, ge=1)
    name: Name
    mode: Literal["event", "count", "state", "dataset"]
    preset: Name
    rule: str = Field(min_length=1, max_length=1500)
    first_us: Index = 0
    step_us: int = Field(default=15_000_000, ge=100_000)
    ownership: str = Field(default="", max_length=300)
    grace_s: Index = 0
    start: Index = 0
    end: Index
    targets: list[Target] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def unique(self):
        require(self.end > self.start, "Choose a nonempty assignment range")
        for key in ("name", "id"):
            require(
                len({getattr(t, key) for t in self.targets}) == len(self.targets),
                "Use unique target names and IDs",
            )
        return self


class Truth(Strict):
    source: Source
    protocol: Protocol
    reviewer: Name
    assignment: Key
    parent: Key
    windows: list[Window] = Field(default_factory=list, max_length=10000)
    labels: list[Label] = Field(default_factory=list, max_length=100000)
    decision: str = Field(default="", max_length=500)


def clock(ledger):
    def pts(f):
        if f["pts"] is not None:
            return Fraction(f["pts"] * f["time_base_num"], f["time_base_den"])

    require(ledger and pts(ledger[0]) is not None, "First source timestamp is unavailable.")
    base = pts(ledger[0])
    times = [round((pts(f) - base) * 1_000_000) if pts(f) is not None else None for f in ledger]
    gaps = [b - a for a, b in zip(times, times[1:]) if a is not None and b is not None and b > a]
    step = int(median(gaps)) if gaps else 1
    flags = []
    prev = -1
    for i, t in enumerate(times):
        reason = None
        if t is None:
            reason = "Missing PTS"
        elif t <= prev:
            reason = "Duplicate or reversed PTS"
        elif i and t - prev > max(500000, step * 4):
            reason = "Timestamp jump"
        if reason:
            flags.append(dict(frame=i, reason=reason))
        if t is not None:
            prev = t
    return dict(times=times, flags=flags, end=max(t for t in times if t is not None) + step)


def nearest(times, t):
    i = bisect_left(times, t)
    return min({max(0, i - 1), min(i, len(times) - 1)}, key=lambda k: (abs(times[k] - t), k))


def schedule(p, c):
    frames = sorted((t, i) for i, t in enumerate(c["times"]) if t is not None and p.start <= i < p.end)
    require(frames, "No timed frames in this assignment")
    times = [a for a, _ in frames]
    end = boundary(c, p.end)
    requests = range(times[0] + p.first_us, end, p.step_us)
    require(len(requests) * len(p.targets) <= 100000, "Choose fewer samples or shorter windows")
    return [(t, frames[nearest(times, t)][1]) for t in requests]


def boundary(c, index):
    if index == len(c["times"]):
        return c["end"]
    times = c["times"]
    while index < len(times) and times[index] is None:
        index += 1
    return times[index] if index < len(times) else c["end"]


def validate(t, c, final=False):
    p = t.protocol
    targets = {x.id for x in p.targets}
    require(p.end <= len(c["times"]), "Assignment outside recording")
    if p.mode == "count":
        require(schedule(p, c), "The first observation falls after the assignment. Reduce the delay.")
    cursor = p.start
    for w in sorted(t.windows, key=lambda w: w.start):
        require(cursor <= w.start < w.end <= p.end, "Coverage ranges overlap or lie outside the assignment")
        if final:
            require(
                cursor == w.start and w.status != "unreviewed", "Review every range or document an exclusion."
            )
            require(w.status == "reviewed" or w.reason.strip(), "Explain excluded or missing footage.")
        cursor = w.end
    require(len({x.id for x in t.labels}) == len(t.labels), "Repeated label ID")
    for x in t.labels:
        require(x.target in targets and p.start <= x.frame < p.end, "Invalid target or frame")
        require(c["times"][x.frame] is not None, "Cannot label a frame without PTS")
        if p.mode == "event":
            require(x.direction and x.end is None, "Choose a crossing direction")
        elif p.mode == "state":
            require(x.end is not None and x.frame < x.end <= p.end, "Close each interval after its start")
    if not final:
        return
    require(cursor == p.end, "Mark coverage explicitly, even for zero crossings.")
    require(any(w.status == "reviewed" for w in t.windows), "Mark at least one reviewed range.")
    for flag in c["flags"]:
        i = flag["frame"]
        if p.start <= i < p.end and (
            reviewed(t, i) or (flag["reason"] == "Timestamp jump" and i > p.start and reviewed(t, i - 1))
        ):
            raise ValueError(
                f"Frame {i} has a timing warning. Exclude the affected frame and the gap before it."
            )
    layout(p)
    if p.mode == "event":
        for x in t.labels:
            require(
                not reviewed(t, x.frame) or (x.direction != "UNSURE" and x.status == "observed"),
                "Resolve unsure crossings or document an exclusion.",
            )
    if p.mode in ("count", "state"):
        from .measure import validate_measure

        validate_measure(t, c)


def layout(p):
    if p.mode == "count":
        from .measure import overlaps, polygon

        for i, x in enumerate(p.targets):
            polygon(x.points)
            if any(overlaps(y.points, x.points) for y in p.targets[:i]):
                require(p.ownership.strip(), "Regions may overlap. Enter a boundary ownership rule.")
    if p.mode == "event":
        for target in p.targets:
            require(
                len(target.points) == 2 and target.points[0] != target.points[1],
                "Draw a threshold line for each door.",
            )


def reviewed(t, i):
    return any(w.start <= i < w.end and w.status == "reviewed" for w in t.windows)


def scoring_windows(t, c):
    prev_end = None
    spans = []
    for w in sorted(t.windows, key=lambda x: x.start):
        if w.status != "reviewed":
            continue
        start, end = boundary(c, w.start), boundary(c, w.end)
        if spans and spans[-1][2] == start and prev_end == w.start:
            spans[-1] = ("", spans[-1][1], end)
        else:
            spans.append(("", start, end))
        prev_end = w.end
    return spans
