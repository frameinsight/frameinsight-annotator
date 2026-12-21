"""Rebuild selection from registered sources and current annotations on every export."""

import json
from bisect import bisect_right
from collections import Counter, defaultdict
from math import ceil, floor
from typing import Literal

from pydantic import Field

from .. import db
from ..attributes import Key, Name, Strict
from ..benchmarks.protocol import boundary
from ..benchmarks.protocol import Source, Truth, digest, require, reviewed, schedule
from ..benchmarks.storage import media, read
from ..geometry import box_items, box_style


class Selection(Strict):
    task: Key | None = None
    kind: Literal["classification", "crops", "yolo", "coco", "mot", "events"] = "classification"
    every_ms: int = Field(default=1000, ge=100, le=86400000)
    cap: int = Field(default=100, ge=1, le=1000)
    per_track: int = Field(default=30, ge=1, le=1000)
    seed: int = 0
    padding: float = Field(default=0.1, ge=0, le=2)
    minimum: int = Field(default=16, ge=1, le=10000)
    channel: str = Field(default="", max_length=80)
    attribute: str = Field(default="", max_length=80)
    contains: str = Field(default="", max_length=80)
    allow_heads: bool = False
    context_s: int = Field(default=3, ge=0, le=60)


class Review(Strict):
    label: str = Field(default="", max_length=160)
    exhaustive: bool = False
    interpolated: bool = False
    reference: Literal["ordinary", "unknown", "decline", "apparent", "verified"] = "ordinary"
    evidence: str = Field(default="", max_length=120)
    reviewer: Name


def attributes(state, track, frame):
    kind = state["object_types"].get(track.get("object_type_id"), {})
    result = {}
    active = {}
    for f in kind.get("fields", []):
        condition = f.get("when")
        if condition and active.get(condition["field"]) != condition["equals"]:
            continue
        entry = (track.get("attributes") or {}).get(f["id"], {})
        answer = entry.get("answer")
        points = entry.get("changes", [])
        i = bisect_right(points, frame, key=lambda x: x["frame"]) - 1
        if i >= 0 and (f["scope"] == "range" or points[i]["frame"] == frame):
            answer = points[i]["answer"]
        if answer:
            value = answer.get("value", answer.get("status"))
            active[f["id"]] = value
            opts = {o["id"]: o["label"] for o in f["options"]}
            result[f["name"]] = (
                [opts.get(x, x) for x in value] if isinstance(value, list) else opts.get(value, value)
            )
    return result


def crop(box, w, h, pad):
    a, b, x, y = box
    dx, dy = (x - a) * pad, (y - b) * pad
    return [max(0, floor(a - dx)), max(0, floor(b - dy)), min(w, ceil(x + dx)), min(h, ceil(y + dy))]


def permitted(c, s):
    row = c.execute("SELECT * FROM lab_sources WHERE hash=?", (s.sha256,)).fetchone()
    return bool(
        row
        and row["partition"] == s.partition == "train"
        and row["origin"] == s.origin == "original"
        and s.approved
        and row["start"] == s.start
        and row["site"] == s.site.casefold()
        and not c.execute("SELECT 1 FROM lab_lineage WHERE hash=?", (s.sha256,)).fetchone()
    )


def candidates(c, pid, q):
    if not q.task:
        require(q.kind == "classification", "Choose a video for boxes or events")
        for row in c.execute("SELECT hash,name FROM lab_images WHERE pid=? ORDER BY hash", (pid,)):
            s = Source.model_validate_json(row["name"])
            yield dict(
                source=s.model_dump(),
                image=row["hash"],
                frame=None,
                label="",
                blocked="" if permitted(c, s) else "Ineligible source",
            )
        return
    doc = read(c, q.task)
    require(doc["pid"] == pid, "Wrong project")
    t = Truth.model_validate(doc["truth"])
    require(
        permitted(c, t.source),
        "Training blocked. Use an approved original training day. Never export validation or test data.",
    )
    vid = doc["vid"]
    v, frames, timing = media(c, pid, vid)
    require(v["source_hash"] == t.source.sha256, "Source changed")
    p = t.protocol
    context = dict(source=t.source.model_dump(), protocol=p.id, version=p.version)
    if q.kind == "events":
        require(p.mode == "event" and doc["frozen"], "Choose frozen training events.")
        for x in t.labels:
            if not reviewed(t, x.frame):
                continue
            us = timing["times"][x.frame]
            w = next(w for w in t.windows if w.start <= x.frame < w.end)
            a = max(timing["times"][w.start], us - q.context_s * 1000000)
            b = min(boundary(timing, w.end), us + q.context_s * 1000000 + 1)
            yield dict(
                **context,
                frame=x.frame,
                label=x.direction,
                event=x.id,
                width=v["width"],
                height=v["height"],
                time_base=[frames[x.frame]["time_base_num"], frames[x.frame]["time_base_den"]],
                target=x.target,
                at_us=us,
                pts=frames[x.frame]["pts"],
                start_us=a,
                end_us=b,
                offset_us=us - a,
                blocked="",
            )
        return
    require(p.mode == "dataset", "Choose a training sample task")
    state = db.get_state(c, pid)["state"]
    by = defaultdict(list)
    for o in state["observations"].values():
        if o["video_id"] == vid:
            by[o["frame_index"]].append(o)
    w, h = v["width"], v["height"]
    flagged = {x["frame"] for x in timing["flags"]}
    if q.kind == "mot":
        require(
            p.end - p.start <= q.cap, "MOT needs every frame. Choose a shorter assignment or raise the limit."
        )
        samples = [(timing["times"][i], i) for i in range(p.start, p.end)]
    else:
        samples = schedule(p.model_copy(update=dict(step_us=q.every_ms * 1000)), timing)
    seen = set()
    for req, i in samples:
        if i in seen:
            continue
        seen.add(i)
        frame = frames[i]
        base = dict(
            **context,
            frame=i,
            requested_us=req,
            at_us=timing["times"][i],
            pts=frame["pts"],
            time_base=[frame["time_base_num"], frame["time_base_den"]],
            width=w,
            height=h,
        )
        blocked = "Timing warning" if i in flagged else ""
        boxes = []
        for o in sorted(by[i], key=lambda o: o["identity_uuid"]):
            key = o["identity_uuid"]
            track = state["identities"][key]
            attrs = attributes(state, track, i)
            for channel, box in box_items(o):
                cls = box_style(track, channel)["class_name"]
                if q.channel and cls != q.channel:
                    continue
                reason = blocked
                if o.get("occluded") or o.get("truncated"):
                    reason = "Occluded or truncated"
                if track.get("person_id") is None and q.kind == "mot":
                    reason = "Track ID required"
                interp = o.get("provenance", {}).get(channel, {}).get("origin") == "interpolated"
                if not (0 <= box[0] < box[2] <= w and 0 <= box[1] < box[3] <= h):
                    reason = "Outside image"
                item = dict(
                    box=box,
                    track=key,
                    number=track.get("person_id"),
                    category=cls,
                    interpolated=interp,
                    blocked=reason,
                )
                boxes.append(item)
                if q.kind != "crops":
                    continue
                rect = crop(box, w, h, q.padding)
                if min(rect[2] - rect[0], rect[3] - rect[1]) < q.minimum:
                    reason = "Below minimum size"
                if not q.channel:
                    reason = "Select a specific box class"
                if any(word in cls.casefold() for word in ("face", "head")) and not q.allow_heads:
                    reason = "Requires head crop approval"
                if (
                    q.contains
                    and q.contains.casefold() not in json.dumps(attrs, ensure_ascii=False).casefold()
                ):
                    continue
                label = attrs.get(q.attribute, "") if q.attribute else cls
                yield dict(
                    **base,
                    **{**item, "blocked": reason},
                    attributes=attrs,
                    rect=rect,
                    label=", ".join(map(str, label)) if isinstance(label, list) else str(label),
                )
        if q.kind == "crops":
            if not boxes:
                yield dict(**base, blocked="No visible box", label="")
        elif q.kind == "classification":
            yield dict(**base, label="", blocked=blocked)
        else:
            yield dict(
                **base,
                boxes=boxes,
                label="",
                blocked=blocked or next((x["blocked"] for x in boxes if x["blocked"]), ""),
                interpolated=any(x["interpolated"] for x in boxes),
            )


def preview(c, pid, q):
    rows = []
    counts = Counter()
    for row in candidates(c, pid, q):
        row["id"] = digest([q.model_dump(exclude={"task"}), row])
        rows.append(row)
        require(len(rows) <= 30000, "Use a smaller range or a longer sample interval")
    if q.kind != "mot":
        rows.sort(key=lambda r: (bool(r["blocked"]), digest([q.seed, r["id"]])))
    selected = []
    for r in rows:
        if len(selected) >= q.cap:
            break
        if r.get("track"):
            if counts[r["track"]] >= q.per_track:
                continue
            counts[r["track"]] += 1
        selected.append(r)
    selected.sort(key=lambda r: r["frame"] or 0)
    for r in selected:
        old = c.execute("SELECT data FROM lab_reviews WHERE pid=? AND id=?", (pid, r["id"])).fetchone()
        r["review"] = json.loads(old[0]) if old else None
    return selected
