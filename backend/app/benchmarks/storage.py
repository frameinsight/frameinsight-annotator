"""Separate snapshots preserve the native v3 annotation schema and revision counter."""

import json
import sqlite3
from threading import Lock
from datetime import datetime, timedelta
from pathlib import Path

from .. import db
from .protocol import Source, Truth, clock, digest, encode, require, uid, validate


def migrate():
    path = Path(db.DB)
    with db.LOCK:
        if path.is_file() and path.stat().st_size:
            with db.connect() as c:
                if (
                    c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").fetchone()
                    and not c.execute(
                        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='lab_tasks'"
                    ).fetchone()
                ):
                    backup = path.with_name(path.name + ".before-lab-" + uid())
                    with sqlite3.connect(backup) as dest:
                        c.backup(dest)
                    backup.chmod(0o600)


def install(c):
    for statement in [
        "CREATE TABLE IF NOT EXISTS lab_tasks(id TEXT PRIMARY KEY, pid TEXT REFERENCES projects(id) ON DELETE CASCADE, vid TEXT, rev INTEGER, data TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS lab_project ON lab_tasks(pid)",
        "CREATE TABLE IF NOT EXISTS lab_history(task TEXT REFERENCES lab_tasks(id) ON DELETE CASCADE, rev INTEGER, data TEXT, PRIMARY KEY(task,rev))",
        "CREATE TABLE IF NOT EXISTS lab_sources(hash TEXT PRIMARY KEY,site TEXT,day TEXT,start TEXT,until TEXT,partition TEXT,origin TEXT)",
        "CREATE TABLE IF NOT EXISTS lab_lineage(hash TEXT PRIMARY KEY,parent TEXT,ranges TEXT)",
        "CREATE TABLE IF NOT EXISTS lab_runs(task TEXT REFERENCES lab_tasks(id) ON DELETE CASCADE, snapshot TEXT, id TEXT PRIMARY KEY, data TEXT)",
        "CREATE TABLE IF NOT EXISTS lab_reviews(pid TEXT REFERENCES projects(id) ON DELETE CASCADE, id TEXT, data TEXT, PRIMARY KEY(pid,id))",
        "CREATE TABLE IF NOT EXISTS lab_images(pid TEXT REFERENCES projects(id) ON DELETE CASCADE, hash TEXT, name TEXT, PRIMARY KEY(pid,hash))",
    ]:
        c.execute(statement)
    c.execute("INSERT OR IGNORE INTO migrations VALUES(4,?)", (db.now(),))


def register(c, s, duration):
    stamp = datetime.fromisoformat(s.start)
    last = stamp + timedelta(microseconds=duration)
    require(
        duration > 0
        and (
            last.date() == stamp.date()
            or (last.date() == stamp.date() + timedelta(days=1) and last.time().isoformat() == "00:00:00")
        ),
        "Split recordings crossing midnight into separate days.",
    )
    site = s.site.strip().casefold()
    day = stamp.date().isoformat()
    partition = s.partition
    parent = c.execute("SELECT parent FROM lab_lineage WHERE hash=?", (s.sha256,)).fetchone()
    if parent:
        original = c.execute("SELECT partition FROM lab_sources WHERE hash=?", (parent[0],)).fetchone()
        require(
            original and original[0] == partition and s.origin == "derived",
            "Trims inherit their registered parent partition. Register the original first.",
        )
    if s.origin == "derived":
        require(parent, "Unknown trim parent. Register and use a traceable source.")
    row = c.execute("SELECT * FROM lab_sources WHERE hash=?", (s.sha256,)).fetchone()
    if row:
        require(
            (site, day, s.start, partition, s.origin)
            == tuple(row[k] for k in ("site", "day", "start", "partition", "origin")),
            "Source already registered. Keep its site, recording time, origin and partition.",
        )
    for existing in c.execute("SELECT * FROM lab_sources WHERE site=? AND partition<>?", (site, partition)):
        if existing["day"] == day or (
            datetime.fromisoformat(existing["start"]) < last
            and stamp < datetime.fromisoformat(existing["until"])
        ):
            raise ValueError(
                "Conflicting partition for this site and recording day or overlapping recording."
            )
    c.execute(
        "INSERT OR IGNORE INTO lab_sources VALUES(?,?,?,?,?,?,?)",
        (s.sha256, site, day, s.start, last.isoformat(), partition, s.origin),
    )


_media_lock = Lock()
_cached = None


def media(c, pid, vid):
    global _cached
    row = c.execute("SELECT data FROM videos WHERE id=? AND project_id=?", (vid, pid)).fetchone()
    require(row, "Choose a video in this project")
    v = json.loads(row[0])
    require(v["status"] == "ready" and v.get("source_hash"), "Finish preparing this video first.")
    key = (str(db.DB), vid, v["source_hash"], v["frame_count"], v.get("decoder"))
    with _media_lock:
        if _cached and _cached[0] == key:
            return v, *_cached[1:]
    frames = [
        dict(pts=x[0], time_base_num=x[1], time_base_den=x[2])
        for x in c.execute(
            "SELECT json_extract(data,'$.pts'),json_extract(data,'$.time_base_num'),json_extract(data,'$.time_base_den') FROM frames WHERE video_id=? ORDER BY frame_index",
            (vid,),
        )
    ]
    require(len(frames) == v["frame_count"], "Frame ledger incomplete")
    timing = clock(frames)
    with _media_lock:
        if len(frames) <= 300000:
            _cached = (key, frames, timing)
    return v, frames, timing


def read(c, task):
    r = c.execute("SELECT * FROM lab_tasks WHERE id=?", (task,)).fetchone()
    if not r:
        raise KeyError("Benchmark not found")
    return dict(id=task, pid=r["pid"], vid=r["vid"], revision=r["rev"], **json.loads(r["data"]))


def write(c, pid, vid, t, *, task=None, revision=0, frozen=False, locked=False, submission=None):
    v, frames, timing = media(c, pid, vid)
    require(v["source_hash"] == t.source.sha256, "Source hash mismatch. Choose the matching video.")
    register(c, t.source, timing["end"])
    validate(t, timing, frozen)
    linked = {(x.track, x.frame) for x in t.labels if x.track}
    if linked:
        tracks = {
            (o["identity_uuid"], o["frame_index"])
            for o in db.get_state(c, pid)["state"]["observations"].values()
            if o["video_id"] == vid
        }
        require(
            linked <= tracks, "Linked track unavailable on the labeled frame. Check the original project."
        )
    if task:
        old = read(c, task)
        if old["revision"] != revision:
            raise db.Conflict(old["revision"])
        was = Truth.model_validate(old["truth"])
        require(not old["frozen"], "Frozen truth is read-only. Create a new revision.")
        require(
            was.assignment == t.assignment and was.parent == t.parent and was.source == t.source,
            "Assignment or source changed",
        )
        if old["locked"] or old.get("sealed"):
            require(t.protocol == was.protocol, "This assignment has a frozen layout.")
        elif t.protocol != was.protocol:
            require(
                t.protocol.version > was.protocol.version, "Increase the protocol version for layout changes."
            )
        locked = old["locked"]
    else:
        task = uid()
        c.execute("INSERT INTO lab_tasks VALUES(?,?,?,0,?)", (task, pid, vid, "{}"))
    truth = t.model_dump()
    doc = dict(
        truth=truth,
        locked=locked,
        frozen=frozen,
        snapshot=digest(truth),
        submission=(submission or uid()) if frozen else None,
        updated=db.now(),
    )
    if revision and old.get("sealed"):
        doc["sealed"] = True
    body = encode(doc)
    require(len(body) <= 16 * 1024**2, "Assignment exceeds 16 MiB. Use shorter windows.")
    c.execute("UPDATE lab_tasks SET rev=?,data=? WHERE id=?", (revision + 1, body.decode(), task))
    c.execute("INSERT INTO lab_history VALUES(?,?,?)", (task, revision + 1, body.decode()))
    # Retain bounded autosave history. Frozen revisions are independent tasks.
    if revision > 50:
        c.execute("DELETE FROM lab_history WHERE task=? AND rev<?", (task, revision - 49))
    return read(c, task)


def archive(c, pid):
    records = []
    for row in c.execute("SELECT id FROM lab_tasks WHERE pid=?", (pid,)):
        item = read(c, row[0])
        item["history"] = [
            json.loads(r[0])
            for r in c.execute("SELECT data FROM lab_history WHERE task=? ORDER BY rev", (row[0],))
        ]
        item["runs"] = [
            json.loads(r[0]) for r in c.execute("SELECT data FROM lab_runs WHERE task=?", (row[0],))
        ]
        records.append(item)
    hashes = {item["truth"]["source"]["sha256"] for item in records}
    hashes.update(
        json.loads(r[0]).get("source_hash")
        for r in c.execute("SELECT data FROM videos WHERE project_id=?", (pid,))
    )
    chain = {r["hash"]: dict(r) for r in c.execute("SELECT * FROM lab_lineage")}
    lineage = []
    for key in tuple(hashes):
        while key in chain:
            link = chain.pop(key)
            lineage.append(link)
            key = link["parent"]
            hashes.add(key)
    sources = [dict(r) for r in c.execute("SELECT * FROM lab_sources") if r["hash"] in hashes]
    reviews = [dict(r) for r in c.execute("SELECT id,data FROM lab_reviews WHERE pid=?", (pid,))]
    return dict(
        version=1,
        tasks=records,
        lineage=lineage,
        sources=sources,
        reviews=reviews,
        images=[dict(r) for r in c.execute("SELECT hash,name FROM lab_images WHERE pid=?", (pid,))],
    )


def restore(c, pid, mapping, doc):
    if not doc:
        return
    require(doc["version"] == 1, "Unknown workspace backup version")
    for r in doc.get("lineage", []):
        c.execute("INSERT OR IGNORE INTO lab_lineage VALUES(?,?,?)", (r["hash"], r["parent"], r["ranges"]))
    for row in sorted(doc.get("sources", []), key=lambda x: x["origin"] == "derived"):
        start = row["start"]
        s = Source(
            sha256=row["hash"],
            site=row["site"],
            partition=row["partition"],
            origin=row["origin"],
            approved=row["partition"] == "train",
            start=start,
            timezone=start[-6:],
            camera="backup",
            session="backup",
            file="backup",
        )
        register(
            c,
            s,
            round(
                (datetime.fromisoformat(row["until"]) - datetime.fromisoformat(start)).total_seconds() * 1e6
            ),
        )
    for item in doc["tasks"]:
        truth = Truth.model_validate(item["truth"])
        require(item["snapshot"] == digest(truth.model_dump()), "Damaged workspace backup")
        current = write(
            c,
            pid,
            mapping[item["vid"]],
            truth,
            locked=item["locked"] or item.get("sealed", False),
            frozen=item["frozen"],
            submission=item["submission"],
        )
        tid = current["id"]
        for rev, h in enumerate(item.get("history", [])[:-1], 1):
            Truth.model_validate(h["truth"])
            c.execute("INSERT INTO lab_history VALUES(?,?,?)", (tid, -rev, encode(h).decode()))
        for run in item.get("runs", []):
            from .delivery import score

            _, _, timing = media(c, pid, current["vid"])
            run = score(current, timing, run["predictions"])
            c.execute(
                "INSERT INTO lab_runs VALUES(?,?,?,?)",
                (tid, current["snapshot"], run["id"], encode(run).decode()),
            )
    for image in doc.get("images", []):
        s = Source.model_validate_json(image["name"])
        require(s.sha256 == image["hash"], "Image metadata mismatch")
        register(c, s, 1)
        c.execute("INSERT INTO lab_images VALUES(?,?,?)", (pid, image["hash"], image["name"]))

    from ..datasets.samples import Review

    for r in doc.get("reviews", []):
        Review.model_validate_json(r["data"])
        c.execute("INSERT INTO lab_reviews VALUES(?,?,?)", (pid, r["id"], r["data"]))


def check_references(c, pid, changes):
    removed = set()
    for change in changes:
        if change.collection == "identities" and change.after is None:
            removed.add(change.id)
        if (
            change.collection == "observations"
            and change.before
            and (not change.after or change.after["identity_uuid"] != change.before["identity_uuid"])
        ):
            removed.add(change.before["identity_uuid"])
    if not removed:
        return
    for row in c.execute("SELECT data FROM lab_tasks WHERE pid=?", (pid,)):
        truth = json.loads(row[0])["truth"]
        affected = [m["frame"] for m in truth["labels"] if m.get("track") in removed]
        if affected:
            raise ValueError(
                f"Track referenced by {truth['protocol']['name']} on frames {affected[:5]}. Preserve this project and edit a separate copy."
            )
