"""Offline score using the same protocol as the desktop application."""

import json
from argparse import ArgumentParser
from pathlib import Path

from .delivery import LIMIT, score, unpack
from .protocol import digest, encode, require, validate


def main():
    parser = ArgumentParser()
    parser.add_argument("truth", type=Path)
    parser.add_argument("predictions", type=Path)
    args = parser.parse_args()
    require(max(args.truth.stat().st_size, args.predictions.stat().st_size) <= LIMIT, "Oversized input")
    t, blind, _, _, timing = unpack(args.truth.read_bytes(), "offline")
    require(not blind, "Use frozen human truth")
    validate(t, timing, True)
    doc = dict(truth=t.model_dump(), snapshot=digest(t.model_dump()), frozen=True)
    run = json.loads(args.predictions.read_bytes())
    print(encode(score(doc, timing, run)["report"]).decode())


if __name__ == "__main__":
    main()
