"""Write only reviewed samples. Use stable filenames independent of user labels."""

import csv
import json
from hashlib import sha256
from io import BytesIO, StringIO
from zipfile import ZIP_DEFLATED, ZipFile

from PIL import Image

from ..benchmarks.protocol import digest, encode, require
from ..config import DATA
from .samples import Review


def pixels(row, vid):
    if row.get("image"):
        path = DATA / "lab-images" / (row["image"] + ".png")
    else:
        path = DATA / "frames" / vid / f"{row['frame']:08d}.png"
    require(path.is_file(), "Reattach original images or rebuild the frame cache.")
    with Image.open(path) as im:
        image = im.convert("RGB")
        if row.get("rect"):
            image = image.crop(row["rect"])
        return image


def yolo(box, w, h):
    a, b, x, y = box
    return [(a + x) / (2 * w), (b + y) / (2 * h), (x - a) / w, (y - b) / h]


def validate_review(q, row, r):
    require(not row["blocked"], "Rejected samples cannot be included")
    if q.kind in ("classification", "crops"):
        require(r.label.strip(), "Choose a label first")
    if q.kind in ("mot", "coco", "yolo"):
        require(r.exhaustive, "Check the entire frame, including negatives")
    require(not row.get("interpolated") or r.interpolated, "Approve interpolated geometry first.")
    if q.kind == "events":
        require(row["label"] == r.label, "The event direction cannot be changed during export")
    if q.kind == "crops" and any(word in q.attribute.casefold() for word in ("age", "gender", "demographic")):
        require(r.reference != "ordinary", "Choose a reference type before exporting demographic answers")
    if r.reference == "verified":
        require(r.evidence.strip(), "Verified references require a source")
    if r.reference in ("decline", "unknown"):
        require(r.label in ("decline", "unknown"), "Use the corresponding reference label")


def build(path, rows, q, vid):
    require(rows, "Review at least one eligible example")
    names = sorted(
        {x["category"] for r in rows for x in r.get("boxes", [])} | ({q.channel} if q.channel else set())
    )
    if q.kind in ("yolo", "mot", "coco"):
        require(names, "Select a class for all-negative sets.")
    if q.kind == "mot":
        require(len(names) == 1 and q.channel, "MOT requires one explicit box class")
    classes = {s: i for i, s in enumerate(names)}
    table = StringIO()
    writer = csv.writer(table)
    writer.writerow(["sample_id", "file", "label", "attributes", "reference", "evidence"])
    records = []
    coco = dict(images=[], annotations=[], categories=[dict(id=i + 1, name=k) for k, i in classes.items()])
    mot = []
    fingerprints = {}
    seen = {}

    def safe(x):
        return "'" + x if x.lstrip().startswith(("=", "+", "-", "@")) else x

    with ZipFile(path, "w", ZIP_DEFLATED, compresslevel=1) as z:
        for n, row in enumerate(rows, 1):
            r = Review.model_validate(row["review"])
            validate_review(q, row, r)
            if q.kind == "events":
                records.append(row)
                continue
            image = pixels(row, vid)
            w, h = image.size
            raw = BytesIO()
            image.save(raw, format="PNG", compress_level=1)
            data = raw.getvalue()
            fingerprint = sha256(data).hexdigest()
            relevant = dict(
                label=r.label,
                reference=r.reference,
                attributes=row.get("attributes"),
                boxes=[(x["category"], x["box"]) for x in row.get("boxes", [])],
            )
            if fingerprint in seen and q.kind != "mot":
                require(
                    seen[fingerprint] == relevant,
                    "Duplicate pixels have different labels. Resolve the conflicting approvals.",
                )
                continue
            seen[fingerprint] = relevant
            tiny = image.convert("L").resize((8, 8))
            mean = sum(tiny.tobytes()) / 64
            sign = sum((v >= mean) << i for i, v in enumerate(tiny.tobytes()))
            near = next((v for k, v in fingerprints.items() if (k ^ sign).bit_count() <= 4), None)
            fingerprints[sign] = row["id"]
            base = row["id"]
            file = "images/" + base + ".png"
            if q.kind == "classification":
                file = "classification/" + digest([r.reference, r.label])[:12] + "/" + base + ".png"
            if q.kind == "mot":
                file = f"img1/{n:06d}.png"
            z.writestr(file, data)
            require(z.fp.tell() < 2 * 1024**3, "Export exceeds 2 GiB. Reduce the sample count.")
            export_row = {**row}
            if r.reference in ("unknown", "decline"):
                export_row.update(attributes={}, label=r.reference)
            records.append(dict(**export_row, file=file, image_sha256=fingerprint, near_duplicate_of=near))
            writer.writerow(
                [
                    base,
                    file,
                    safe(r.label),
                    encode(export_row.get("attributes", {})).decode(),
                    r.reference,
                    safe(r.evidence),
                ]
            )
            if q.kind == "coco":
                coco["images"].append(dict(id=n, file_name=file, width=w, height=h))
            lines = []
            for box in row.get("boxes", []):
                a, b, x, y = box["box"]
                idx = classes[box["category"]]
                lines.append(" ".join(map(str, [idx, *yolo(box["box"], w, h)])))
                if q.kind == "mot":
                    mot.append(",".join(map(str, [n, box["number"], a + 1, b + 1, x - a, y - b, 1, 1, 1])))
                if q.kind == "coco":
                    coco["annotations"].append(
                        dict(
                            id=len(coco["annotations"]) + 1,
                            image_id=n,
                            category_id=idx + 1,
                            bbox=[a, b, x - a, y - b],
                            area=(x - a) * (y - b),
                            iscrowd=0,
                        )
                    )
            if q.kind == "yolo":
                z.writestr("labels/" + base + ".txt", "\n".join(lines))
        if q.kind == "yolo":
            z.writestr("data.yaml", "path: .\ntrain: images\nnames: " + json.dumps(names) + "\n")
        if q.kind == "coco":
            z.writestr("instances.json", encode(coco))
        if q.kind == "mot":
            require(len(rows) > 1, "MOT requires multiple frames")
            delta = rows[1]["at_us"] - rows[0]["at_us"]
            require(
                delta > 0 and all(abs(b["at_us"] - a["at_us"] - delta) <= 2 for a, b in zip(rows, rows[1:])),
                "MOT sequence needs constant rate",
            )
            z.writestr("gt/gt.txt", "\n".join(mot))
            z.writestr(
                "seqinfo.ini",
                f"[Sequence]\nname=sequence\nimDir=img1\nframeRate={1000000 / delta:g}\nseqLength={len(rows)}\nimWidth={w}\nimHeight={h}\nimExt=.png\n",
            )
        z.writestr("labels.csv", table.getvalue())
        z.writestr(
            "manifest.json",
            encode(
                dict(
                    schema="frameinsight.dataset",
                    version=1,
                    split="train",
                    selection=q.model_dump(exclude={"task"}),
                    classes=classes,
                    samples=records,
                )
            ),
        )
