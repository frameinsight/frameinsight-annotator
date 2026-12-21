import json
from pathlib import Path

from fastapi import APIRouter, Form, UploadFile
from fastapi.responses import Response

from .. import db
from ..attributes import Strict
from ..video import sha256
from . import delivery
from .protocol import Truth, digest, encode, require, schedule, uid
from .storage import media, read, write

router = APIRouter(prefix="/api/lab")


class Edit(Strict):
    truth: Truth
    revision: int
    freeze: bool = False


@router.get("/projects/{pid}")
def tasks(pid: str):
    with db.connect() as c:
        return [
            dict(id=r["id"], vid=r["vid"], revision=r["rev"], **json.loads(r["data"]))
            for r in c.execute("SELECT * FROM lab_tasks WHERE pid=? ORDER BY rowid DESC", (pid,))
        ]


@router.get("/projects/{pid}/{vid}/clock")
def timebase(pid: str, vid: str):
    with db.connect() as c:
        v, _, timing = media(c, pid, vid)
        source = c.execute("SELECT * FROM lab_sources WHERE hash=?", (v["source_hash"],)).fetchone()
        return dict(**timing, registered=dict(source) if source else None)


@router.post("/projects/{pid}/{vid}")
def create(pid: str, vid: str, t: Truth):
    with db.transaction() as c:
        return write(c, pid, vid, t)


@router.post("/tasks/{task}")
def edit(task: str, body: Edit):
    with db.transaction() as c:
        old = read(c, task)
        return write(
            c, old["pid"], old["vid"], body.truth, task=task, revision=body.revision, frozen=body.freeze
        )


@router.post("/tasks/{task}/revise")
def revise(task: str, reviewer: str):
    with db.transaction() as c:
        old = read(c, task)
        require(old["frozen"], "Freeze the previous snapshot first")
        t = Truth.model_validate(
            {**old["truth"], "parent": old["snapshot"], "reviewer": reviewer, "decision": ""}
        )
        return write(c, old["pid"], old["vid"], t, locked=old["locked"])


@router.get("/tasks/{task}/export")
def export(task: str, assignment: bool = False):
    with db.transaction() as c:
        doc = read(c, task)
        _, frames, timing = media(c, doc["pid"], doc["vid"])
        if assignment:
            from .protocol import layout

            layout(Truth.model_validate(doc["truth"]).protocol)
            require(not doc["locked"], "Use the original lead assignment.")
            if not doc.get("sealed"):
                doc["sealed"] = True
                body = {k: v for k, v in doc.items() if k not in ("id", "vid", "pid", "revision")}
                c.execute("UPDATE lab_tasks SET data=? WHERE id=?", (encode(body).decode(), task))
        lineage = c.execute(
            "SELECT parent,ranges FROM lab_lineage WHERE hash=?", (doc["truth"]["source"]["sha256"],)
        ).fetchone()
        raw = delivery.package(
            doc,
            frames,
            timing,
            assignment,
            dict(parent=lineage["parent"], sections=json.loads(lineage["ranges"])) if lineage else None,
        )
    return Response(
        raw,
        media_type="application/zip",
        headers={
            "Content-Disposition": 'attachment; filename="benchmark-'
            + ("assignment" if assignment else "truth")
            + '.zip"'
        },
    )


@router.post("/projects/{pid}/{vid}/import")
def load_package(pid: str, vid: str, file: UploadFile, reviewer: str = Form(...)):
    t, blind, sub, rows, expected = delivery.unpack(file.file.read(delivery.LIMIT + 1), reviewer)
    with db.transaction() as c:
        v, frames, timing = media(c, pid, vid)
        require(
            sha256(Path(v["source"])) == t.source.sha256 == v["source_hash"],
            "Choose the matching original. Source hash mismatch.",
        )
        require(expected == timing, "Recording timestamps differ")
        for row in rows:
            i = row["label"]["frame"]
            require(
                i < len(frames)
                and row["pts"] == frames[i]["pts"]
                and row["at_us"] == timing["times"][i]
                and row["time_base"] == [frames[i]["time_base_num"], frames[i]["time_base_den"]],
                "Frame ledger mismatch",
            )
        for item in c.execute("SELECT id,data FROM lab_tasks WHERE pid=?", (pid,)):
            prev = json.loads(item["data"])
            if not blind and prev["submission"] == sub:
                require(prev["snapshot"] == digest(t.model_dump()), "Submission ID conflict")
                return read(c, item["id"])
            if prev["truth"]["assignment"] == t.assignment and prev["truth"]["parent"] == t.parent:
                require(
                    prev["truth"]["protocol"] == t.protocol.model_dump()
                    and prev["truth"]["source"] == t.source.model_dump(),
                    "Conflicting source or assignment version",
                )
        return write(c, pid, vid, t, frozen=not blind, locked=True, submission=sub)


@router.get("/tasks/{task}/template")
def template(task: str):
    with db.connect() as c:
        doc = read(c, task)
        require(doc["frozen"], "Freeze first")
        template = delivery.prediction_template(doc)
        if doc["truth"]["protocol"]["mode"] == "count":
            from .protocol import reviewed

            t = Truth.model_validate(doc["truth"])
            template["rows"] = [
                dict(id=uid(), target=x.target, at_us=x.requested_us, value=None)
                for x in t.labels
                if reviewed(t, x.frame)
            ]
        return template


@router.get("/tasks/{task}/runs")
def runs(task: str):
    with db.connect() as c:
        doc = read(c, task)
        return [
            json.loads(r[0])
            for r in c.execute(
                "SELECT data FROM lab_runs WHERE task=? AND snapshot=? ORDER BY rowid DESC",
                (task, doc["snapshot"]),
            )
        ]


@router.post("/tasks/{task}/runs")
def score(task: str, run: dict):
    require(len(encode(run)) <= delivery.LIMIT, "Prediction run exceeds size limit")
    with db.transaction() as c:
        doc = read(c, task)
        _, _, timing = media(c, doc["pid"], doc["vid"])
        result = delivery.score(doc, timing, run)
        c.execute(
            "INSERT INTO lab_runs VALUES(?,?,?,?)",
            (task, doc["snapshot"], result["id"], encode(result).decode()),
        )
        return result


@router.get("/tasks/{task}/schedule")
def samples(task: str):
    with db.connect() as c:
        doc = read(c, task)
        _, _, timing = media(c, doc["pid"], doc["vid"])
        return schedule(Truth.model_validate(doc["truth"]).protocol, timing)


@router.get("/tasks/{task}/inspect/{frame}")
def inspect(task: str, frame: int):
    from ..geometry import box_items
    from ..multicam import list_sessions
    from .protocol import nearest

    with db.connect() as c:
        doc = read(c, task)
        require(
            not doc["locked"] and doc["truth"]["source"]["partition"] == "train",
            "Track hints are for lead training review only",
        )
        pid, vid = doc["pid"], doc["vid"]
        p = db.get_state(c, pid)
        _, _, local = media(c, pid, vid)
        require(0 <= frame < len(local["times"]) and local["times"][frame] is not None, "Invalid frame")
        groups = []
        for session in list_sessions(pid, c) + [
            dict(
                name="Local",
                assignments=[],
                cameras=[dict(name="This camera", video_id=vid, offset_seconds=0)],
            )
        ]:
            by = {x["video_id"]: x for x in session["cameras"]}
            if vid not in by:
                continue
            at = local["times"][frame] + round(by[vid]["offset_seconds"] * 1e6)
            links = {(a["video_id"], a["identity_uuid"]): a["person_uuid"] for a in session["assignments"]}
            people = set()
            counts = {}
            ambiguous = False
            for key, cam in by.items():
                _, _, other = media(c, pid, key)
                us = at - round(cam["offset_seconds"] * 1e6)
                times = other["times"]
                if not 0 <= us < other["end"] or other["flags"]:
                    counts[cam["name"]] = None
                    ambiguous = True
                    continue
                i = nearest(times, us)
                ids = {
                    o["identity_uuid"]
                    for o in p["state"]["observations"].values()
                    if o["video_id"] == key and o["frame_index"] == i and any(box_items(o))
                }
                counts[cam["name"]] = len(ids)
                resolved = {links.get((key, x), x) for x in ids}
                ambiguous |= len(by) > 1 and (
                    len(resolved) != len(ids) or any((key, x) not in links for x in ids)
                )
                people.update(resolved)
            groups.append(
                dict(name=session["name"], counts=counts, unique=None if ambiguous else len(people))
            )
        return groups


@router.get("/tasks/{task}/compare/{other}")
def compare(task: str, other: str):
    from .team import compare, compatible

    with db.connect() as c:
        doc = read(c, task)
        a, b = compatible(doc, read(c, other))
        _, _, timing = media(c, doc["pid"], doc["vid"])
        return compare(a, b, timing)


class Decision(Strict):
    reviewer: str
    note: str
    use_other: list[str]


@router.post("/tasks/{task}/decide/{other}")
def decide(task: str, other: str, body: Decision):
    from .team import compatible

    with db.transaction() as c:
        left, right = read(c, task), read(c, other)
        a, b = compatible(left, right)
        require(body.note.strip(), "Record the reason for this decision.")
        selected = set(body.use_other)
        require(selected <= {x.id for x in a.protocol.targets}, "Invalid target")
        labels = [x for x in a.labels if x.target not in selected] + [
            x for x in b.labels if x.target in selected
        ]
        t = Truth.model_validate(
            {
                **a.model_dump(),
                "reviewer": body.reviewer,
                "parent": left["snapshot"],
                "labels": labels,
                "windows": a.windows if a.windows == b.windows else [],
                "decision": f"Compared {left['submission']} and {right['submission']}. {body.note}",
            }
        )
        return write(c, left["pid"], left["vid"], t, locked=True)


@router.get("/projects/{pid}/{vid}/draw")
def draw_ranges(pid: str, vid: str, start_s: int, end_s: int, seed: int):
    from .protocol import nearest
    from .team import draw

    with db.connect() as conn:
        _, _, c = media(conn, pid, vid)
        require(
            not c["flags"] and end_s * 1000000 <= c["end"],
            "Use a fully timed recording covering those hours.",
        )
        return [
            dict(
                start=nearest(c["times"], s * 1000000),
                end=len(c["times"])
                if (s + 600) * 1000000 == c["end"]
                else nearest(c["times"], (s + 600) * 1000000),
            )
            for s in draw(seed, start_s, end_s)
        ]


@router.post("/projects/{pid}/reports/pool")
def pool(pid: str, ids: list[str]):
    """Recalculate per-snapshot matches first. Never pool competing answers for the same coverage."""
    from datetime import datetime, timedelta
    from .match import totals
    from .measure import count_metrics
    from .protocol import scoring_windows, reviewed

    require(1 <= len(ids) <= 200 and len(set(ids)) == len(ids), "Choose distinct reports")
    clips = []
    cells = []
    periods = {}
    profiles = set()
    with db.connect() as c:
        c.execute("BEGIN")
        for key in ids:
            row = c.execute("SELECT * FROM lab_runs WHERE id=?", (key,)).fetchone()
            require(row, "Report unavailable")
            doc = read(c, row["task"])
            require(
                doc["pid"] == pid and row["snapshot"] == doc["snapshot"],
                "Report does not belong to this project and revision",
            )
            t = Truth.model_validate(doc["truth"])
            p = t.protocol
            require(
                p.mode in ("event", "count") and t.source.origin != "derived",
                "Choose original event or count sources",
            )
            _, _, timing = media(c, pid, doc["vid"])
            prediction = json.loads(row["data"])["predictions"]
            s = t.source
            profiles.add(
                (
                    s.partition,
                    s.purpose,
                    p.mode,
                    p.preset,
                    p.rule,
                    p.step_us,
                    p.first_us,
                    prediction["model"],
                    prediction["sample_hz"],
                    prediction["preprocessing"],
                )
            )
            require(len(profiles) == 1, "Use one split, purpose, measurement and prediction profile.")
            stamp = datetime.fromisoformat(s.start)
            for _, a, b in scoring_windows(t, timing):
                start, end = stamp + timedelta(microseconds=a), stamp + timedelta(microseconds=b)
                for scope in [(s.site.casefold(), s.camera.casefold()), s.sha256]:
                    used = periods.setdefault(scope, [])
                    require(
                        all(start >= y or end <= x for x, y in used),
                        "Overlapping reviewed periods. Choose a single revision per window.",
                    )
                    used.append((start, end))
            result = delivery.score(doc, timing, prediction)["report"]
            clips.append(
                dict(
                    id=key,
                    file=s.file,
                    scope=s.model_dump(),
                    snapshot=doc["snapshot"],
                    metrics=result["metrics"],
                    exposure_us=result["exposure_us"],
                )
            )
            if p.mode == "count":
                answers = {(x["target"], x["at_us"]): x["value"] for x in prediction["rows"]}
                cells.extend(
                    (x.value, answers[x.target, x.requested_us]) for x in t.labels if reviewed(t, x.frame)
                )
    if cells:
        metrics = dict(total=count_metrics(cells))
    else:
        metrics = {
            k: totals(
                *(sum(x["metrics"][k][field] for x in clips) for field in ("actual", "predicted", "matched"))
            )
            for k in ("total", "IN", "OUT")
        }
    return dict(metrics=metrics, exposure_us=sum(x["exposure_us"] for x in clips), clips=clips)


@router.get("/projects/{pid}/reports")
def reports(pid: str):
    with db.connect() as c:
        return [
            dict(id=r["id"], description=" · ".join((r["file"], r["name"], r["model"], r["id"][:6])))
            for r in c.execute(
                """SELECT runs.id,
                json_extract(runs.data,'$.predictions.model') AS model,
                json_extract(t.data,'$.truth.source.file') AS file,
                json_extract(t.data,'$.truth.protocol.name') AS name
                FROM lab_runs runs JOIN lab_tasks t ON t.id=runs.task WHERE t.pid=?
                AND json_extract(t.data,'$.truth.protocol.mode') IN ('event','count') ORDER BY runs.rowid DESC""",
                (pid,),
            )
        ]
