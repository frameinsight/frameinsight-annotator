import json
import shutil
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from threading import BoundedSemaphore

from fastapi import APIRouter, Form, UploadFile
from fastapi.responses import FileResponse
from PIL import Image, ImageOps
from pydantic import Field
from starlette.background import BackgroundTask

from .. import db
from ..benchmarks.protocol import Digest, Source, digest, require, uid
from ..benchmarks.storage import read, register
from ..config import DATA
from ..video import sha256 as file_hash
from .delivery import build, validate_review
from .samples import Review, Selection, preview

router = APIRouter(prefix="/api/datasets")
slots = BoundedSemaphore(1)


class Check(Selection):
    sample: Digest
    review: Review | None


class Batch(Selection):
    approvals: dict[Digest, Digest] = Field(min_length=1, max_length=1000)


def options(q):
    return Selection.model_validate(q.model_dump(include=set(Selection.model_fields)))


@router.post("/{pid}/images")
def upload(pid: str, file: UploadFile, source: str = Form(...)):
    raw = file.file.read(32 * 1024**2 + 1)
    require(len(raw) <= 32 * 1024**2, "Use images up to 32 MiB")
    meta = json.loads(source)
    require(isinstance(meta, dict), "Expected source metadata")
    path = DATA / "lab-images"
    path.mkdir(exist_ok=True)
    try:
        with Image.open(BytesIO(raw), formats=["JPEG", "PNG", "WEBP"]) as im:
            require(
                im.width * im.height <= 25000000 and getattr(im, "n_frames", 1) == 1,
                "Use a single image below 25 megapixels.",
            )
            image = ImageOps.exif_transpose(im).convert("RGB")
            out = BytesIO()
            image.save(out, "PNG", compress_level=1)
    except (OSError, Image.DecompressionBombError) as e:
        raise ValueError("Invalid image") from e
    key = sha256(raw).hexdigest()
    s = Source.model_validate({**meta, "file": file.filename, "sha256": key})
    with db.transaction() as c:
        require(c.execute("SELECT 1 FROM projects WHERE id=?", (pid,)).fetchone(), "Missing project")
        register(c, s, 1)
        # Also register normalized pixels so a metadata-only change cannot switch splits.
        register(c, s.model_copy(update=dict(sha256=sha256(out.getvalue()).hexdigest())), 1)
        temp = path / (uid() + ".tmp")
        try:
            temp.write_bytes(out.getvalue())
            temp.replace(path / (key + ".png"))
        finally:
            temp.unlink(missing_ok=True)
        c.execute("INSERT OR IGNORE INTO lab_images VALUES(?,?,?)", (pid, key, s.model_dump_json()))
    return dict(hash=key)


@router.get("/{pid}/images/{key}")
def image(pid: str, key: Digest):
    with db.connect() as c:
        require(
            c.execute("SELECT 1 FROM lab_images WHERE pid=? AND hash=?", (pid, key)).fetchone(),
            "Unknown image",
        )
    path = DATA / "lab-images" / (key + ".png")
    require(path.is_file(), "Reattach this image from the original source.")
    return FileResponse(path)


@router.post("/{pid}/preview")
def inspect(pid: str, q: Selection):
    with db.connect() as c:
        c.execute("BEGIN")
        return [dict(**r, approval=digest(r["review"]) if r["review"] else None) for r in preview(c, pid, q)]


@router.post("/{pid}/review")
def review(pid: str, q: Check):
    with db.transaction() as c:
        row = next((x for x in preview(c, pid, options(q)) if x["id"] == q.sample), None)
        require(row, "Sample changed. Preview again.")
        if q.review:
            validate_review(q, row, q.review)
            c.execute(
                "INSERT OR REPLACE INTO lab_reviews VALUES(?,?,?)",
                (pid, q.sample, q.review.model_dump_json()),
            )
        else:
            c.execute("DELETE FROM lab_reviews WHERE pid=? AND id=?", (pid, q.sample))
    return dict(approval=digest(q.review.model_dump()) if q.review else None)


@router.post("/{pid}/export")
def export(pid: str, q: Batch):
    require(slots.acquire(blocking=False), "Another dataset is being packaged.")
    path = DATA / "exports" / (uid() + ".zip")
    try:
        with db.connect() as c:
            c.execute("BEGIN")
            opt = options(q)
            all_rows = preview(c, pid, opt)
            rows = [r for r in all_rows if r["id"] in q.approvals]
            require(
                len(rows) == len(q.approvals)
                and all(r["review"] and digest(r["review"]) == q.approvals[r["id"]] for r in rows),
                "Source or approvals changed. Preview and review the new samples.",
            )
            if q.kind == "mot":
                require(len(rows) == len(all_rows), "Review every frame in the sequence.")
            vid = None
            if q.task:
                vid = read(c, q.task)["vid"]
                video = json.loads(c.execute("SELECT data FROM videos WHERE id=?", (vid,)).fetchone()[0])
                require(
                    file_hash(Path(video["source"])) == video["source_hash"],
                    "Original recording has changed.",
                )
            require(
                shutil.disk_usage(path.parent).free
                > sum(r.get("width", 0) * r.get("height", 0) * 3 for r in rows) + 100 * 1024**2,
                "Insufficient space. Reduce the batch size.",
            )
            build(path, rows, opt, vid)
        return FileResponse(
            path, filename="dataset.zip", background=BackgroundTask(path.unlink, missing_ok=True)
        )
    except Exception:
        path.unlink(missing_ok=True)
        raise
    finally:
        slots.release()
