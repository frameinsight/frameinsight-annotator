"""Synthetic fixtures only. No external media, kit or video paths."""

import json
from io import BytesIO
from types import SimpleNamespace
from zipfile import ZipFile

import pytest
from test_domain import project as project
from PIL import Image

from backend.app import db
from backend.app.benchmarks import api, delivery, storage
from backend.app.benchmarks.intervals import summarize
from backend.app.benchmarks.match import events
from backend.app.benchmarks.measure import count_metrics, polygon
from backend.app.benchmarks.protocol import (
    Label,
    Source,
    Truth,
    Window,
    clock,
    digest,
    schedule,
    uid,
    validate,
)
from backend.app.config import DATA
from backend.app.datasets import api as data
from backend.app.datasets.delivery import yolo
from backend.app.datasets.samples import Selection
from backend.app.video import sha256


def marks(times, side="IN", door="a"):
    return [dict(id=str(i), target=door, at_us=t * 1000, direction=side) for i, t in enumerate(times)]


@pytest.mark.parametrize(
    "truth,predicted,expected",
    [
        ([], [], 0),
        ([], [0], 0),
        ([0], [], 0),
        ([0], [2000], 1),
        ([0], [2001], 0),
        ([0, 0], [0], 1),
        ([0, 0], [0, 0], 2),
        ([0, 1900], [1500, 3700], 2),
        ([0, 3000], [2500], 1),
    ],
)
def test_match(truth, predicted, expected):
    r = events(marks(truth), marks(predicted), [("", 0, 5000000)])
    assert r["metrics"]["total"]["matched"] == expected
    if truth == [0, 3000]:
        assert r["errors"][-1]["delta_us"] == -500000


def test_boundaries():
    a = marks([0, 1999, 2050, 5000])
    r = events(a, marks([2100]), [("", 0, 2000000), ("", 2100000, 5000000)])
    assert r["excluded"] == [2, 0] and r["metrics"]["total"]["matched"] == 0
    for b in (marks([0], "OUT"), marks([0], door="other")):
        assert events(marks([0]), b, [("", 0, 1)])["metrics"]["total"]["extra"] == 1
    with pytest.raises(ValueError):
        events([], [], [("a", 0, 9), ("a", 8, 10)])


def source(h, split="train", site=None):
    return Source(
        file="sample.mp4",
        site=site or uid(),
        camera="A",
        session="A",
        sha256=h,
        start="2020-01-01T10:00:00+05:00",
        timezone="+05:00",
        origin="original",
        partition=split,
        approved=True,
    )


def sample(project, mode="event", split="train"):
    p, v = project
    pid = p["id"]
    file = DATA / "originals" / (v + ".mp4")
    file.write_bytes(v.encode())
    video = {**p["videos"][v], "source": str(file), "source_hash": sha256(file), "frame_count": 4}
    ledger = [dict(pts=i, time_base_num=1, time_base_den=1000) for i in (20, 120, 220, 320)]
    with db.transaction() as c:
        c.execute("UPDATE videos SET data=? WHERE id=?", (json.dumps(video), v))
        for i, r in enumerate(ledger):
            c.execute("INSERT INTO frames VALUES(?,?,?)", (v, i, json.dumps(r)))
    t = Truth(
        source=source(video["source_hash"], split),
        reviewer="one",
        parent=uid(),
        assignment=uid(),
        protocol=dict(
            id=uid(),
            name="Demo",
            preset="Door",
            mode=mode,
            rule="sample",
            end=4,
            step_us=100000,
            targets=[dict(id="a", name="Entry", points=[[0, 0], [1, 1]])],
        ),
        windows=[Window(start=0, end=4, status="reviewed")],
    )
    return pid, v, t, clock(ledger)


def test_clock_grid_and_zero(project):
    _, _, t, c = sample(project, "count")
    p = t.protocol
    p.targets[0].points = [[0, 0], [0, 1], [1, 1], [1, 0]]
    c["times"][2] = 300000
    assert schedule(p, c)[2] == (200000, 1)
    with pytest.raises(ValueError, match="grid"):
        validate(t, c, True)
    t.labels = [Label(id=uid(), target="a", frame=i, requested_us=req, value=0) for req, i in schedule(p, c)]
    validate(t, c, True)
    with pytest.raises(ValueError):
        polygon([[0, 0], [0, 1], [1, 0], [1, 1]])
    m = count_metrics([(0, 0), (2, None), (None, 0), (0, 1)])
    assert m["correct"] == 1 and m["mae"] == 0.5 and m["abstentions"] == 1 and m["false_occupied"] == 1
    flagged = clock(
        [dict(pts=i, time_base_num=1, time_base_den=1000) for i in (0, 40, 40, None, 80, 120, 1200)]
    )
    assert len(flagged["flags"]) == 3


def test_team(project):
    pid, v, t, c = sample(project)
    t.labels = [Label(id=uid(), target="a", frame=0, direction="IN")]
    doc = api.create(pid, v, t)

    def upload(raw):
        return SimpleNamespace(file=BytesIO(raw))

    blind = api.export(doc["id"], True).body
    incoming = api.load_package(pid, v, upload(blind), "two")
    assert not incoming["truth"]["labels"] and incoming["locked"]
    frozen = api.edit(doc["id"], api.Edit(truth=t, revision=1, freeze=True))
    with pytest.raises(ValueError, match="read-only"):
        api.edit(doc["id"], api.Edit(truth=t, revision=2))
    raw = api.export(doc["id"]).body
    returned = api.load_package(pid, v, upload(raw), "lead")
    assert returned["id"] == doc["id"] and returned["truth"] == t.model_dump()
    run = api.template(doc["id"])
    run.update(model="v1", rows=marks([0]))
    assert api.score(doc["id"], run)["report"]["metrics"]["total"]["f1"] == 1
    new = api.revise(doc["id"], "lead")
    assert not api.runs(new["id"])
    with db.transaction() as conn:
        backup = storage.archive(conn, pid)
        storage.restore(conn, pid, {v: v}, backup)
    assert any(r["snapshot"] == frozen["snapshot"] for r in api.tasks(pid))
    original = DATA / "originals" / (v + ".mp4")
    original.write_bytes(b"changed")
    with pytest.raises(ValueError, match="hash mismatch"):
        api.load_package(pid, v, upload(raw), "lead")
    with pytest.raises(ValueError):
        delivery.unpack(b"bad", "lead")


def test_staffing():
    spans = []
    cursor = 0
    for minutes, value in [(15, 2), (5, 1), (7, 0), (18, 2), (3, None), (12, 1)]:
        stop = cursor + minutes * 60000000
        spans.append((cursor, stop, value))
        cursor = stop
    assert summarize(spans, cursor) == dict(
        staffed_s=3000, unstaffed_s=420, unknown_s=180, longest_empty_s=420
    )


@pytest.mark.parametrize("split", ["validation", "test", "unassigned"])
def test_partition(project, split):
    pid, v, t, c = sample(project, "dataset", split)
    task = api.create(pid, v, t)
    with pytest.raises(ValueError, match="blocked"):
        data.inspect(pid, Selection(task=task["id"]))
    with db.transaction() as conn:
        s = source(digest(v), site=t.source.site)
        with pytest.raises(ValueError):
            storage.register(conn, s, 5000000)
        conn.execute("INSERT INTO lab_lineage VALUES(?,?,?)", (digest(v), t.source.sha256, "[]"))
        with pytest.raises(ValueError, match="inherit"):
            storage.register(conn, source(digest(v)), 3000000)


def test_dataset(project):
    pid, v, t, c = sample(project, "dataset")
    task = api.create(pid, v, t)["id"]
    path = DATA / "frames" / v
    path.mkdir()
    ident = dict(
        id="t",
        person_id=1,
        class_name="Head",
        object_type_id="o",
        attributes={
            "hat": {
                "changes": [dict(frame=0, answer=dict(value="cap")), dict(frame=2, answer=dict(value="bare"))]
            },
            "override": {"changes": [dict(frame=1, answer=dict(value="unclear"))]},
        },
    )
    kind = dict(
        id="o",
        fields=[
            dict(id=k, name=k, options=[], scope=scope)
            for k, scope in [("hat", "range"), ("override", "frame")]
        ],
    )
    with db.transaction() as conn:
        for col, x in [("identities", ident), ("object_types", kind)]:
            conn.execute("INSERT INTO entities VALUES(?,?,?,?)", (pid, col, x["id"], json.dumps(x)))
        for i in range(4):
            Image.new("RGB", (640, 360), (i, 10, 10)).save(path / f"{i:08d}.png")
            if i == 3:
                continue
            o = dict(
                identity_uuid="t",
                frame_index=i,
                video_id=v,
                person_visible=[0, 0, 40, 40],
                provenance={"person_visible": dict(origin="interpolated")},
            )
            conn.execute("INSERT INTO entities VALUES(?,?,?,?)", (pid, "observations", str(i), json.dumps(o)))
    for k in ("crops", "yolo", "mot", "coco"):
        q = dict(task=task, kind=k, every_ms=100, channel="Head", allow_heads=True, attribute="hat")
        rows = data.inspect(pid, Selection(**q))
        if k == "crops":
            assert [r["label"] for r in rows[:3]] == ["cap", "cap", "bare"]
            assert rows[-1]["blocked"] and rows[0]["rect"] == [0, 0, 44, 44]
            assert ["override" in r["attributes"] for r in rows[:3]] == [False, True, False]
        approvals = {}
        for r in rows:
            if r["blocked"]:
                continue
            args = dict(**q, sample=r["id"], review=dict(reviewer="qa", label=r["label"]))
            with pytest.raises(ValueError):
                data.review(pid, data.Check(**args))
            args["review"].update(interpolated=True, exhaustive=True)
            approvals[r["id"]] = data.review(pid, data.Check(**args))["approval"]
        manifests = []
        for _ in range(2):
            output = data.export(pid, data.Batch(**q, approvals=approvals))
            with ZipFile(output.path) as z:
                manifests.append(z.read("manifest.json"))
                if k == "yolo":
                    assert not z.read("labels/" + rows[-1]["id"] + ".txt")
                    assert list(map(float, z.read("labels/" + rows[0]["id"] + ".txt").split())) == [
                        0,
                        *yolo([0, 0, 40, 40], 640, 360),
                    ]
                if k == "mot":
                    assert z.read("gt/gt.txt").decode().startswith("1,1,1,1,40,40")
                if k == "coco":
                    assert json.loads(z.read("instances.json"))["annotations"][0]["bbox"] == [0, 0, 40, 40]
        assert manifests[0] == manifests[1]


def test_three_independent_reviews(project):
    pid, v, t, c = sample(project)
    lead = api.create(pid, v, t)
    raw = api.export(lead["id"], True).body
    reviews = []
    for index in range(3):
        item = api.load_package(pid, v, SimpleNamespace(file=BytesIO(raw)), f"reviewer{index}")
        answer = Truth.model_validate(item["truth"])
        answer.labels = [Label(id=uid(), target="a", frame=index, direction="OUT" if index == 2 else "IN")]
        answer.windows = t.windows
        reviews.append(api.edit(item["id"], api.Edit(truth=answer, revision=1, freeze=True))["id"])
    assert api.compare(*reviews[:2])["targets"][0]["events"]["f1"] == 1
    assert api.compare(*reviews[1:])["targets"][0]["events"]["f1"] == 0
    decision = api.decide(*reviews[1:], api.Decision(note="Replayed", reviewer="lead", use_other=["a"]))
    assert decision["truth"]["labels"][0]["direction"] == "OUT"
    assert len([x for x in api.tasks(pid) if x["frozen"]]) == 3


def test_camera_alignment(project, monkeypatch):
    from backend.app import multicam

    pid, v, t, c = sample(project, "count")
    doc = api.create(pid, v, t)
    other = uid()
    with db.transaction() as conn:
        copy = json.loads(conn.execute("SELECT data FROM videos WHERE id=?", (v,)).fetchone()[0])
        copy["id"] = other
        conn.execute("INSERT INTO videos VALUES(?,?,?)", (other, pid, json.dumps(copy)))
        conn.execute("INSERT INTO frames SELECT ?,frame_index,data FROM frames WHERE video_id=?", (other, v))
        for vid, frame in [(v, 1), (other, 0)]:
            for i in "ab":
                obs = dict(
                    identity_uuid=vid + i, video_id=vid, frame_index=frame, person_visible=[1, 2, 3, 4]
                )
                conn.execute(
                    "INSERT INTO entities VALUES(?,?,?,?)", (pid, "observations", uid(), json.dumps(obs))
                )
    links = [
        dict(video_id=vid, identity_uuid=vid + i, person_uuid="shared" if i == "a" else vid + i)
        for vid in (v, other)
        for i in "ab"
    ]
    session = dict(
        name="test",
        cameras=[
            dict(video_id=v, name="A", offset_seconds=0),
            dict(video_id=other, name="B", offset_seconds=0.1),
        ],
        assignments=links,
    )
    monkeypatch.setattr(multicam, "list_sessions", lambda *_: [session])
    assert api.inspect(doc["id"], 1)[0] == dict(name="test", unique=3, counts={"A": 2, "B": 2})
    assert api.inspect(doc["id"], 0)[0]["unique"] is None
    links.pop()
    assert api.inspect(doc["id"], 1)[0]["unique"] is None


def test_image_registration(project):
    p, _ = project
    buf = BytesIO()
    Image.new("RGB", (31, 47), "#4f7a92").save(buf, "PNG")
    raw = buf.getvalue()

    def attach(s):
        return data.upload(
            p["id"], SimpleNamespace(filename="demo.png", file=BytesIO(raw)), s.model_dump_json()
        )

    attach(source(digest("A"), "validation"))
    with pytest.raises(ValueError):
        attach(source(digest("B")))
    item = data.inspect(p["id"], Selection())[0]
    assert item["blocked"]
    with pytest.raises(ValueError):
        data.review(p["id"], data.Check(sample=item["id"], review=dict(reviewer="A", label="test")))


def test_adjoining_spans(project):
    pid, v, t, c = sample(project, "state")
    t.protocol.preset = "Kitchen staffing"
    t.labels = [
        Label(id=uid(), target="a", frame=0, end=2, value=2),
        Label(id=uid(), target="a", frame=2, end=4, value=0),
    ]
    validate(t, c, True)
    doc = dict(truth=t.model_dump(), snapshot=digest(t.model_dump()), frozen=True)
    run = delivery.prediction_template(doc)
    run.update(model="model", rows=[dict(target="a", at_us=0, end_us=400000, id="a", value=2)])
    metrics = delivery.score(doc, c, run)["report"]["metrics"]["target/a"]
    assert metrics["time_weighted_mae"] == 1 and metrics["staffed_s"] == 0.2 and metrics["unstaffed_s"] == 0.2
    t.labels[1].frame = 1
    with pytest.raises(ValueError, match="overlap"):
        validate(t, c, True)


def test_pooled_disjoint(project):
    pid, v, t, c = sample(project)
    reports = []
    for a, b in [(0, 2), (2, 4), (1, 4)]:
        t.windows = [Window(start=a, end=b, status="reviewed")]
        t.protocol.start = a
        t.protocol.end = b
        t.assignment = uid()
        t.labels = [Label(id=uid(), target="a", frame=a, direction="IN")]
        item = api.create(pid, v, t)
        api.edit(item["id"], api.Edit(truth=t, revision=1, freeze=True))
        run = api.template(item["id"])
        run.update(model="example", rows=marks([a * 100]) if a == 0 else [])
        reports.append(api.score(item["id"], run)["id"])
    result = api.pool(pid, reports[:2])
    assert result["metrics"]["total"]["f1"] == pytest.approx(2 / 3)
    assert result["exposure_us"] == 400000
    with pytest.raises(ValueError, match="Overlapping"):
        api.pool(pid, reports)


def test_count_template_and_explicit_abstention(project):
    pid, vid, t, c = sample(project, "count")
    t.protocol.targets[0].points = [[0, 0], [0, 1], [1, 1], [1, 0]]
    t.labels = [
        Label(id=uid(), target="a", frame=i, value=i % 2, requested_us=req)
        for req, i in schedule(t.protocol, c)
    ]
    doc = api.create(pid, vid, t)
    api.edit(doc["id"], api.Edit(truth=t, revision=1, freeze=True))
    run = api.template(doc["id"])
    run["model"] = "trial"
    assert all(row["value"] is None for row in run["rows"])
    run["rows"][0]["value"] = 0
    result = api.score(doc["id"], run)
    assert result["report"]["metrics"]["total"]["exact"] == 0.25
    assert api.reports(pid)[0]["id"] == result["id"]
    run["rows"].pop()
    with pytest.raises(ValueError, match="explicit"):
        api.score(doc["id"], run)


def test_bad_geometry_and_timing_exclusions(project):
    pid, vid, t, c = sample(project)
    t.protocol.targets[0].points = []
    doc = api.create(pid, vid, t)
    with pytest.raises(ValueError, match="threshold"):
        api.export(doc["id"], True)
    t.protocol.targets[0].points = [[0, 0], [1, 1]]
    c["flags"] = [{"reason": "Timestamp jump", "frame": 2}]
    with pytest.raises(ValueError, match="timing"):
        validate(t, c, True)
    t.windows = [
        Window(start=0, end=1, status="reviewed"),
        Window(start=1, end=3, status="excluded", reason="gap"),
        Window(start=3, end=4, status="reviewed"),
    ]
    validate(t, c, True)


def test_replay_schedule():
    from backend.app.benchmarks.team import draw

    values = draw(123, 3600, 46800)
    assert values == draw(123, 3600, 46800)
    assert all(3600 + i * 7200 <= start <= 3600 + (i + 1) * 7200 - 600 for i, start in enumerate(values))
