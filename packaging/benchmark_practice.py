"""Generate a standalone synthetic practice backup and assignment. No existing database is opened."""

import json
import os
import sys
import tempfile
from fractions import Fraction
from pathlib import Path
from zipfile import ZipFile

import av
from PIL import Image, ImageDraw


def scene(i):
    im = Image.new("RGB", (640, 360), "#202f3e")
    g = ImageDraw.Draw(im)
    for x in range(0, 640, 40):
        g.line((x, 0, x, 360), "#293948")
    for y in range(0, 360, 40):
        g.line((0, y, 640, y), "#293948")
    for y in (0, 275):
        g.rectangle((304, y, 336, y + 85), "#5f7888")
    g.text((24, 28), "LOBBY     /     PRACTICE", fill="#bfcfda")
    g.text((520, 28), "INSIDE   >", fill="#84e5be")
    x = round(100 + 440 * (1 - abs(i - 150) / 150))
    g.ellipse((x - 33, 244, x + 33, 255), fill="#142132")
    g.rounded_rectangle((x - 14, 205, x + 14, 249), radius=6, fill="#889dab")
    g.rounded_rectangle((x - 25, 150, x + 25, 216), radius=12, fill="#57b99d")
    g.ellipse((x - 18, 116, x + 18, 154), fill="#f8cc92")
    if i < 150:
        g.pieslice((x - 21, 108, x + 21, 146), 180, 360, fill="#ff7955")
        g.rectangle((x - 19, 125, x + 26, 129), fill="#f2965e")
    return im, x


def make(out, root):
    os.environ["FRAMEINSIGHT_DATA"] = str(root)
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from backend.app import db, formats, video
    from backend.app.benchmarks import api, storage
    from backend.app.benchmarks.protocol import Truth, uid
    from backend.app.main import NewProject, create_project
    from backend.app.schema import Identity, Observation, Segment

    db.init()
    out.mkdir(parents=True, exist_ok=True)
    clip = out / "practice.mp4"
    boxes = []
    with av.open(str(clip), "w") as container:
        stream = container.add_stream("libx264", rate=Fraction(5))
        stream.width, stream.height, stream.pix_fmt = 640, 360, "yuv420p"
        for i in range(300):
            im, x = scene(i)
            boxes.append([x - 28, 104, x + 28, 158])
            for packet in stream.encode(av.VideoFrame.from_image(im)):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    p = create_project(
        NewProject(
            name="Practice studio",
            classes=["Head"],
            object_types=[
                dict(
                    id="person",
                    name="Person",
                    fields=[
                        dict(
                            id="cap",
                            name="Headwear",
                            kind="single",
                            required=False,
                            scope="range",
                            options=[dict(id="cap", label="Cap"), dict(id="bare", label="Bare")],
                        )
                    ],
                )
            ],
        )
    )
    pid = p["id"]
    vid = video.import_video(pid, clip)["video_id"]
    video.POOL.shutdown()
    v = db.snapshot(pid)["videos"][vid]
    assert v["status"] == "ready"
    track = Identity(
        id=uid(),
        person_id=1,
        object_type_id="person",
        class_name="Head",
        attributes=dict(
            cap=dict(
                changes=[dict(frame=0, answer=dict(value="cap")), dict(frame=150, answer=dict(value="bare"))]
            )
        ),
    )
    segment = Segment(id=uid(), video_id=vid, identity_uuid=track.id, start=0)
    with db.transaction() as c:

        def insert(col, row):
            c.execute("INSERT INTO entities VALUES(?,?,?,?)", (pid, col, row.id, row.model_dump_json()))

        insert("identities", track)
        insert("segments", segment)
        for i, box in enumerate(boxes):
            insert(
                "observations",
                Observation(
                    id=uid(),
                    video_id=vid,
                    identity_uuid=track.id,
                    frame_index=i,
                    segment_id=segment.id,
                    person_visible=box,
                ),
            )
    for mode in ("event", "count", "state", "dataset"):
        name, region, points = {
            "event": ("Door crossings", "Entrance", [[0.5, 0.22], [0.5, 0.78]]),
            "count": ("Zone count", "Lobby", [[0.05, 0.2], [0.46, 0.2], [0.46, 0.8], [0.05, 0.8]]),
            "state": ("Kitchen occupancy", "Room", []),
            "dataset": ("Training samples", "Sample", []),
        }[mode]
        t = Truth(
            source=dict(
                file=clip.name,
                sha256=v["source_hash"],
                site="Synthetic studio",
                camera="Lobby",
                session="Practice",
                start="2020-01-01T10:00:00+00:00",
                timezone="+00:00",
                partition="train",
                origin="original",
                approved=True,
                purpose="practice",
            ),
            reviewer="Practice",
            parent=uid(),
            assignment=uid(),
            protocol=dict(
                id=uid(),
                name=name,
                preset=name,
                mode=mode,
                end=300,
                rule="Mark the center crossing the line. Count returns separately."
                if mode == "event"
                else "Use the synthetic figure.",
                targets=[dict(id=uid(), name=region, points=points)],
            ),
        )
        doc = api.create(pid, vid, t)
        if mode == "event":
            (out / "assignment.zip").write_bytes(api.export(doc["id"], True).body)
    data = formats.native_manifest(db.snapshot(pid))
    data["videos"][vid]["source"] = clip.name
    with db.connect() as c:
        data["workspaces"] = storage.archive(c, pid)
    with ZipFile(out / "practice-project.zip", "w") as z:
        z.writestr("native/project.json", json.dumps(data))
        z.write(clip, "originals/" + vid + ".mp4")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as root:
        make(Path(sys.argv[1]), Path(root))
