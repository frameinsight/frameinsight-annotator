import { useState, useEffect, useRef } from 'react';
import { frameImageCache } from '../frame-image-cache';
import { clamp, toSource } from '../geometry';
import type { Video } from '../types';
import type { Target, Point } from './model';
export function Player({
  v,
  f,
  targets,
  active,
  apply,
  ready,
  hide,
}: {
  v: Video;
  f: number;
  targets: Target[];
  active: string;
  apply?: (p: Point[]) => void;
  ready: (n: number) => void;
  hide: boolean;
}) {
  const [pic, image] = useState<HTMLImageElement>(),
    [err, error] = useState(''),
    [zoom, scale] = useState(1),
    [pan, move] = useState([0, 0]),
    [angle, rotate] = useState(0);
  const drag = useRef<number[] | undefined>(undefined),
    canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let live = true;
    error('');
    const load = (n: number) => frameImageCache.load(v.id + ':' + n, '/api/videos/' + v.id + '/frames/' + n);
    load(f)
      .then((im) => {
        if (!live) return;
        image(im);
        if (f + 1 < v.frame_count) void load(f + 1).catch(() => {});
      })
      .catch((e) => {
        if (live) error(String(e));
      });
    return () => {
      live = false;
    };
  }, [f, v.id]);
  useEffect(() => {
    if (pic && canvas.current) {
      canvas.current.getContext('2d')!.drawImage(pic, 0, 0);
      ready(Number(pic.src.split('/').pop()));
    }
  }, [pic]);
  const w = v.width,
    h = v.height;
  return (
    <div className="lstage" onWheel={(e) => scale(clamp(zoom - e.deltaY * 0.002, 1, 6))}>
      <div className="ltools">
        <button onClick={() => scale(Math.min(zoom + 0.25, 6))}>+</button>
        <button onClick={() => scale(Math.max(zoom - 0.25, 1))}>−</button>
        <button
          onClick={() => {
            scale(1);
            move([0, 0]);
            rotate(0);
          }}
        >
          Fit
        </button>
        <button onClick={() => rotate((angle + 90) % 360)}>Rotate</button>
        <small>Shift + drag to pan</small>
      </div>
      {err ? (
        <p role="alert">{err} · Reopen the recording to rebuild its cache.</p>
      ) : (
        <div
          style={{
            aspectRatio: w + '/' + h,
            width: angle % 180 ? 'min(100cqh,' + (100 * h) / w + 'cqw)' : 'min(100cqw,' + (100 * w) / h + 'cqh)',
            transform: 'translate(' + pan[0] + 'px,' + pan[1] + 'px) rotate(' + angle + 'deg) scale(' + zoom + ')',
          }}
        >
          <canvas ref={canvas} width={w} height={h} />
          <svg
            viewBox={'0 0 ' + w + ' ' + h}
            onPointerDown={(e) => {
              const i = (e.target as SVGElement).dataset.vertex;
              drag.current = [e.clientX, e.clientY, ...pan, e.shiftKey ? -2 : i == null ? -1 : +i];
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (d?.[4] === -2) move([d[2] + e.clientX - d[0], d[3] + e.clientY - d[1]]);
            }}
            onPointerCancel={() => (drag.current = undefined)}
            onPointerUp={(e) => {
              const d = drag.current;
              drag.current = undefined;
              const sel = targets.find((x) => x.id === active);
              if (!d || !apply || !sel || d[4] === -2) return;
              const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(
                e.currentTarget.getScreenCTM()!.inverse(),
              );
              const [x, y] = toSource(pt.x, pt.y, { x: 0, y: 0, scale: 1 });
              const p: Point = [clamp(x / w, 0, 1), clamp(y / h, 0, 1)];
              const next = sel.points.slice();
              if (d[4] >= 0) next[d[4]] = p;
              else next.push(p);
              apply(next);
            }}
          >
            {targets.map((t) => {
              const pts = t.points.map(([x, y]) => [x * w, y * h]),
                sel = t.id === active,
                color = sel ? '#53f0c0' : '#fbc573';
              if (!pts.length) return null;
              const [[x, y], [ex, ey] = [x, y]] = pts,
                midX = (x + ex) / 2,
                midY = (y + ey) / 2,
                unit = Math.max(1, w / 800);
              return (
                <g key={t.id} fill={color} stroke={color} strokeWidth={2 * unit}>
                  <polygon points={pts.join(' ')} fillOpacity=".16" />
                  {pts.length === 2 && (
                    <g
                      transform={
                        'translate(' +
                        midX +
                        ' ' +
                        midY +
                        ') rotate(' +
                        ((Math.atan2(ey - y, ex - x) * 180) / Math.PI + (t.reverse ? 180 : 0)) +
                        ') scale(' +
                        unit +
                        ')'
                      }
                    >
                      <path d="M0 22V-25 M-6 -17L0 -25 6 -17" fill="none" />
                      <text x="6" y="-14" stroke="none" fontSize="13">
                        IN
                      </text>
                    </g>
                  )}
                  {!hide && (
                    <text
                      x={x}
                      y={Math.max(unit * 16, y - unit * 8)}
                      stroke="#101419"
                      paintOrder="stroke"
                      fontSize={unit * 14}
                    >
                      {t.name}
                    </text>
                  )}
                  {sel &&
                    apply &&
                    pts.map(([cx, cy], i) => (
                      <circle key={i} data-vertex={i} cx={cx} cy={cy} r={5 * unit} fill="#111" />
                    ))}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}
