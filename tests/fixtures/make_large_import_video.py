"""Generate lightweight, real 5,001-frame media for large-import browser QA."""
import sys
from pathlib import Path

import av
from PIL import Image

path = Path(sys.argv[1])
path.parent.mkdir(parents=True, exist_ok=True)
if path.is_file():
    with av.open(str(path)) as existing:
        if existing.streams.video[0].frames == 5001:
            raise SystemExit(0)
with av.open(str(path), 'w') as output:
    stream = output.add_stream('libx264', rate=25)
    stream.width, stream.height, stream.pix_fmt = 160, 90, 'yuv420p'
    stream.options = {'preset': 'ultrafast', 'crf': '30'}
    for index in range(5001):
        frame = av.VideoFrame.from_image(Image.new('RGB', (160, 90), (30 + index % 3, 40, 50)))
        for packet in stream.encode(frame): output.mux(packet)
    for packet in stream.encode(): output.mux(packet)
