"""Portable annotation packages. No extraction, local paths, pixels or executable entries."""

import json
from hashlib import sha256
from io import BytesIO
from zipfile import ZIP_DEFLATED, BadZipFile, ZipFile

from .match import events
from .protocol import (
    Truth,
    boundary,
    digest,
    encode,
    require,
    reviewed,
    scoring_windows,
    uid,
)

LIMIT = 32 * 1024**2
NAMES = {"event": "events", "count": "counts", "state": "intervals", "dataset": "attributes"}


def package(doc, ledger, c, assignment=False, lineage=None):
    t = Truth.model_validate(doc["truth"])
    if not assignment:
        require(doc["frozen"], "Freeze human truth before exporting.")
    p = t.protocol
    meta = dict(
        format="frameinsight.benchmark",
        lineage=lineage,
        version=1,
        kind="assignment" if assignment else "truth",
        source=t.source.model_dump(),
        protocol_id=p.id,
        assignment=t.assignment,
        parent=t.parent,
        snapshot=None if assignment else doc["snapshot"],
        submission=None if assignment else doc["submission"],
    )
    lines = []
    if not assignment:
        for row in t.labels:
            f = ledger[row.frame]
            lines.append(
                encode(
                    dict(
                        label=row.model_dump(),
                        pts=f["pts"],
                        time_base=[f["time_base_num"], f["time_base_den"]],
                        at_us=c["times"][row.frame],
                        end_us=boundary(c, row.end) if row.end is not None else None,
                    )
                )
            )
    entries = {
        "timing.json": encode({k: c[k] for k in ("times", "flags", "end")}),
        "manifest.json": encode(meta),
        "protocol.json": encode(p.model_dump(exclude={"targets"})),
        "geometry.json": encode([x.model_dump() for x in p.targets]),
        "review.json": encode({} if assignment else dict(reviewer=t.reviewer, decision=t.decision)),
        "windows.jsonl": b"" if assignment else b"\n".join(encode(w.model_dump()) for w in t.windows),
    }
    for key in NAMES.values():
        entries[key + ".jsonl"] = b"\n".join(lines) if key == NAMES[p.mode] else b""
    entries["SHA256SUMS"] = "".join(
        sha256(data).hexdigest() + "  " + name + "\n" for name, data in entries.items()
    ).encode()
    require(sum(map(len, entries.values())) <= LIMIT, "Package exceeds 32 MiB. Use smaller windows.")
    buf = BytesIO()
    with ZipFile(buf, "w", ZIP_DEFLATED) as z:
        for key, data in entries.items():
            z.writestr(key, data)
    return buf.getvalue()


def unpack(raw, reviewer):
    require(len(raw) <= LIMIT, "Package exceeds size limit")
    expected = {
        "timing.json",
        "manifest.json",
        "protocol.json",
        "geometry.json",
        "review.json",
        "windows.jsonl",
        "SHA256SUMS",
    } | {k + ".jsonl" for k in NAMES.values()}
    try:
        with ZipFile(BytesIO(raw)) as z:
            require(
                len(z.infolist()) == len(expected)
                and set(z.namelist()) == expected
                and sum(i.file_size for i in z.infolist()) <= LIMIT,
                "Invalid package entries or size",
            )
            files = {n: z.read(n) for n in expected}
        sums = files.pop("SHA256SUMS").decode().splitlines()
        require(
            sorted(sums) == sorted(sha256(v).hexdigest() + "  " + k for k, v in files.items()),
            "Package checksum mismatch",
        )
        m = json.loads(files["manifest.json"])
        require(
            set(m)
            == {
                "format",
                "lineage",
                "version",
                "kind",
                "source",
                "protocol_id",
                "assignment",
                "parent",
                "snapshot",
                "submission",
            },
            "Unexpected manifest fields",
        )
        p = json.loads(files["protocol.json"])
        p["targets"] = json.loads(files["geometry.json"])
        require(
            m["format"] == "frameinsight.benchmark" and m["version"] == 1 and p["id"] == m["protocol_id"],
            "Unsupported package",
        )
        review = json.loads(files["review.json"])
        rows = [json.loads(x) for x in files[NAMES[p["mode"]] + ".jsonl"].splitlines()]
        windows = [json.loads(x) for x in files["windows.jsonl"].splitlines()]
        blind = m["kind"] == "assignment"
        require(blind or m["kind"] == "truth", "Expected assignment or human truth")
        require(all(not files[n + ".jsonl"] for k, n in NAMES.items() if k != p["mode"]), "Unexpected labels")
        if blind:
            require(not m["snapshot"] and not m["submission"], "Unexpected truth identifiers")
            require(
                not any(files[n + ".jsonl"] for n in NAMES.values()) and not windows and not review,
                "Assignments cannot contain labels",
            )
        t = Truth.model_validate(
            dict(
                source=m["source"],
                protocol=p,
                assignment=m["assignment"],
                parent=m["parent"],
                reviewer=reviewer if blind else review["reviewer"],
                decision=review.get("decision", ""),
                labels=[x["label"] for x in rows],
                windows=windows,
            )
        )
        require(
            blind
            or (
                m["snapshot"] == digest(t.model_dump())
                and isinstance(m["submission"], str)
                and len(m["submission"]) == 36
            ),
            "Truth snapshot mismatch",
        )
        return t, blind, m["submission"], rows, json.loads(files["timing.json"])
    except (KeyError, TypeError, AttributeError, BadZipFile, RuntimeError, IndexError, UnicodeError) as e:
        raise ValueError("Invalid benchmark ZIP") from e


def prediction_template(doc):
    t = doc["truth"]
    return dict(
        format="frameinsight.predictions",
        version=1,
        model="replace-me",
        source_hash=t["source"]["sha256"],
        protocol_id=t["protocol"]["id"],
        protocol_version=t["protocol"]["version"],
        snapshot=doc["snapshot"],
        targets=[{"id": x["id"], "name": x["name"]} for x in t["protocol"]["targets"]],
        sample_hz=5,
        preprocessing="describe processing",
        rows=[],
    )


def score(doc, timing, run):
    require(doc["frozen"], "Freeze a reviewed snapshot first")
    template = prediction_template(doc)
    require(
        isinstance(run, dict)
        and all(
            run.get(k) == template[k]
            for k in [
                "format",
                "version",
                "source_hash",
                "protocol_id",
                "protocol_version",
                "snapshot",
                "targets",
            ]
        ),
        "Prediction source, snapshot or protocol mismatch. Start with the current template.",
    )
    require(
        isinstance(run.get("model"), str)
        and run["model"].strip()
        and run["model"] != "replace-me"
        and isinstance(run.get("preprocessing"), str)
        and run["preprocessing"].strip()
        and type(run.get("sample_hz")) in (int, float)
        and 0 < run["sample_hz"] < 100000,
        "Describe model version, sampling and preprocessing.",
    )
    t = Truth.model_validate(doc["truth"])
    p = t.protocol
    rows = run.get("rows")
    require(isinstance(rows, list) and len(rows) <= 100000, "Expected prediction rows")
    for row in rows:
        require(
            isinstance(row, dict) and row.get("target") in {x.id for x in p.targets},
            "Unknown prediction target",
        )
        require(isinstance(row.get("id"), str) and 0 < len(row["id"]) <= 100, "Each prediction needs an ID")
        require(
            type(row.get("at_us")) == int
            and boundary(timing, p.start) <= row["at_us"] < boundary(timing, p.end),
            "Prediction time outside assignment",
        )
    require(len(set(x["id"] for x in rows)) == len(rows), "Repeated prediction ID")
    if p.mode == "event":
        actual = [
            dict(id=x.id, at_us=timing["times"][x.frame], direction=x.direction, target=x.target)
            for x in t.labels
            if reviewed(t, x.frame)
        ]
        require(
            all(x.get("direction") in ["IN", "OUT"] and not x.get("clip") for x in rows),
            "Use IN or OUT for this recording",
        )
        result = events(
            actual,
            [{k: r[k] for k in ("id", "target", "direction", "at_us")} for r in rows],
            scoring_windows(t, timing),
        )
    else:
        from .measure import report

        result = report(t, timing, rows)
    result["exposure_us"] = sum(end - start for _, start, end in scoring_windows(t, timing))
    result["exclusions"] = [w.model_dump() for w in t.windows if w.status != "reviewed"]
    return dict(id=uid(), snapshot=doc["snapshot"], predictions=run, report=result)
