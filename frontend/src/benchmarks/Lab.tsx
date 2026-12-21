import { Pool } from './Pool';
import { useState, useEffect } from 'react';
import { ArrowLeft, Plus, ChartNoAxesCombined, Database } from 'lucide-react';
import { api, post } from '../api';
import type { Video } from '../types';
import { type Task, type Clock, type Source, presets, target, uuid, secs } from './model';
import Editor from './Editor';
import Builder from '../datasets/Builder';
import './lab.css';

type Props = { pid: string; videos: Video[]; mode: 'data' | 'bench'; back: () => void };
export function SourceFields({
  source: s,
  change,
  locked = false,
}: {
  source: Source;
  change: (s: Source) => void;
  locked?: boolean;
}) {
  const set = (v: Partial<Source>) => change({ ...s, ...v });
  return (
    <div className="lfields">
      {(['site', 'camera', 'session'] as const).map((k) => (
        <label key={k}>
          {k}
          <input
            required
            maxLength={80}
            disabled={locked && k === 'site'}
            value={s[k]}
            onChange={(e) => set({ [k]: e.target.value })}
          />
        </label>
      ))}
      <label>
        Recorded locally
        <input
          required
          disabled={locked}
          type="datetime-local"
          step="1"
          value={s.start}
          onChange={(e) => set({ start: e.target.value })}
        />
      </label>
      <label>
        UTC offset
        <input
          required
          disabled={locked}
          value={s.timezone}
          placeholder="+05:00"
          onChange={(e) => set({ timezone: e.target.value })}
        />
      </label>
      <label>
        Uncertainty (ms)
        <input
          type="number"
          min={0}
          value={s.uncertainty_ms}
          onChange={(e) => set({ uncertainty_ms: +e.target.value })}
        />
      </label>
      {(['origin', 'partition', 'purpose'] as const).map((k) => (
        <label key={k}>
          {k}
          <select
            disabled={locked && k !== 'purpose'}
            value={s[k]}
            onChange={(e) => set({ [k]: e.target.value, approved: false })}
          >
            {{
              partition: ['validation', 'test', 'train', 'unassigned'],
              origin: ['unknown', 'original', 'regression', 'derived'],
              purpose: ['representative', 'practice', 'challenge'],
            }[k].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
      ))}
      {s.partition === 'train' && (
        <label>
          <input
            type="checkbox"
            required
            checked={s.approved}
            onChange={(e) => set({ approved: e.target.checked })}
          />{' '}
          Lead approved this new original and entire recording day for training
        </label>
      )}
    </div>
  );
}
export function blank(): Source {
  return {
    site: '',
    session: '',
    camera: '',
    file: '',
    sha256: '',
    start: '',
    timezone: '',
    partition: 'validation',
    origin: 'unknown',
    purpose: 'representative',
    approved: false,
    uncertainty_ms: 0,
  };
}
export default function Lab({ pid, videos, mode, back }: Props) {
  const data = mode === 'data',
    base = '/lab/projects/' + pid;
  const [list, setList] = useState<Task[]>([]),
    [doc, open] = useState<Task>(),
    [clock, setClock] = useState<Clock>(),
    [vid, video] = useState(videos[0]?.id || ''),
    [s, source] = useState(blank),
    [err, error] = useState(''),
    [busy, setBusy] = useState(false),
    [reviewer, who] = useState(''),
    [preset, choose] = useState(data ? 'Training samples' : 'Door crossings'),
    [range, span] = useState([0, 0]),
    [first, offset] = useState(0),
    [step, cadence] = useState(15),
    [name, title] = useState(''),
    [images, showImages] = useState(false);
  const [seed, setSeed] = useState(1),
    [draw, setDraw] = useState<{ start: number; end: number }[]>([]);
  const [layoutID, reuse] = useState('');
  const [op, initial, rule] = presets[preset];
  const v = videos.find((x) => x.id === vid),
    url = base + '/' + vid;
  async function run(fn: () => Promise<void>) {
    error('');
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      error(String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!doc)
      api<Task[]>(base)
        .then(setList)
        .catch((e) => error(String(e)));
  }, [doc, base]);
  useEffect(() => {
    if (!v) return;
    setDraw([]);
    let live = true;
    setClock(undefined);
    error('');
    api<Clock>(url + '/clock')
      .then((c) => {
        if (!live) return;
        const r = c.registered;
        setClock(c);
        span([0, v.frame_count]);
        source((old) => ({
          ...blank(),
          site: old.site,
          session: old.session,
          timezone: old.timezone,
          partition: old.partition,
          ...(r
            ? {
                site: r.site,
                partition: r.partition,
                origin: r.origin,
                timezone: r.start!.slice(-6),
                start: r.start!.slice(0, -6),
              }
            : {}),
          file: v.name,
          sha256: v.source_hash,
        }));
      })
      .catch((e) => error(String(e)));
    return () => {
      live = false;
    };
  }, [url]);
  const close = () => open(undefined);
  if (data && (images || doc))
    return (
      <Builder
        pid={pid}
        doc={images ? undefined : doc}
        back={() => {
          close();
          showImages(false);
        }}
      />
    );
  if (doc && clock && v && v.id === doc.vid && clock.times.length === v.frame_count)
    return <Editor key={doc.id} task={doc} v={v} c={clock} back={close} open={open} list={list} />;
  const [a, b] = range,
    duration = clock ? ((clock.times[b] ?? clock.end) - (clock.times[a] ?? 0)) / 1e6 : 0;
  return (
    <main className="lab">
      <header>
        <button onClick={back}>
          <ArrowLeft />
          Project
        </button>
        {data ? <Database /> : <ChartNoAxesCombined />}
        <h2>{data ? 'Dataset Builder' : 'Feature Benchmark'}</h2>
        {data && (
          <button className="primary" onClick={() => showImages(true)}>
            Images & folders
          </button>
        )}
      </header>
      <div className="lhome">
        <form
          className="lcard"
          onSubmit={(e) => {
            e.preventDefault();
            if (!v || !clock) return;
            void run(async () => {
              if (data && s.partition !== 'train')
                throw Error('Training blocked. Select an approved original training day.');
              const saved = list.find((x) => x.id === layoutID && x.truth.protocol.mode === op)?.truth.protocol;
              const protocol = {
                id: uuid(),
                name: name.trim() || preset,
                preset,
                mode: op,
                rule,
                start: a,
                end: b,
                first_us: Math.round(first * 1e6),
                step_us: Math.round(step * 1e6),
                targets: saved ? saved.targets : [target(initial)],
                ownership: saved?.ownership || '',
                version: saved ? saved.version + 1 : 1,
              };
              open(
                await post<Task>(url, {
                  protocol,
                  assignment: uuid(),
                  parent: uuid(),
                  reviewer,
                  source: { ...s, start: s.start + s.timezone },
                }),
              );
            });
          }}
        >
          <h2>{data ? 'Sample a recording' : 'New assignment'}</h2>
          {!v ? (
            <p>Use New video in this project first. Wait until indexing finishes.</p>
          ) : (
            <>
              <label>
                Recording
                <select value={vid} onChange={(e) => video(e.target.value)}>
                  {videos.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
              </label>
              <small>SHA-256 · {v.source_hash}</small>
              <div className="lfields">
                <label>
                  Reviewer ID
                  <input required value={reviewer} onChange={(e) => who(e.target.value)} />
                </label>
                <label>
                  Name
                  <input placeholder={preset} value={name} onChange={(e) => title(e.target.value)} />
                </label>
                {!data && (
                  <label>
                    Measure
                    <select
                      value={preset}
                      onChange={(e) => {
                        choose(e.target.value);
                        cadence(e.target.value === 'Seated count' ? 30 : 15);
                      }}
                    >
                      {Object.keys(presets)
                        .slice(0, -1)
                        .map((k) => (
                          <option key={k}>{k}</option>
                        ))}
                    </select>
                  </label>
                )}
              </div>
              <p>{rule}</p>
              {!data && (
                <label>
                  Camera layout
                  <select value={layoutID} onChange={(e) => reuse(e.target.value)}>
                    <option value="">New layout</option>
                    {list
                      .filter(
                        (x) =>
                          x.truth.protocol.mode === op && x.truth.protocol.targets.some((y) => y.points.length),
                      )
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.truth.source.camera} · {x.truth.protocol.name} · v{x.truth.protocol.version}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              <SourceFields source={s} change={source} locked={!!clock?.registered} />
              <div className="lfields">
                {range.map((x, i) => (
                  <label key={i}>
                    {i ? 'End (exclusive)' : 'First frame'}
                    <input
                      required
                      type="number"
                      min={0}
                      max={v.frame_count}
                      value={x}
                      onChange={(e) => span(i ? [a, +e.target.value] : [+e.target.value, b])}
                    />
                  </label>
                ))}
                {op === 'count' && (
                  <>
                    <label>
                      Start after (s)
                      <input
                        type="number"
                        min={0}
                        step=".1"
                        value={first}
                        onChange={(e) => offset(+e.target.value)}
                      />
                    </label>
                    <label>
                      Every (s)
                      <input
                        type="number"
                        min=".1"
                        step=".1"
                        value={step}
                        onChange={(e) => cadence(+e.target.value)}
                      />
                    </label>
                  </>
                )}
              </div>
              {clock && clock.end >= 3600000000 && (
                <details>
                  <summary>Draw six ten-minute windows</summary>
                  <p>
                    Use the first and end frames above for opening hours. Share the same seed across aligned
                    recordings.
                  </p>
                  <label>
                    Seed
                    <input type="number" value={seed} onChange={(e) => setSeed(+e.target.value)} />
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      run(async () =>
                        setDraw(
                          await api(
                            url +
                              '/draw?start_s=' +
                              Math.ceil((clock.times[a] || 0) / 1e6) +
                              '&end_s=' +
                              Math.floor((clock.times[b] ?? clock.end) / 1e6) +
                              '&seed=' +
                              seed,
                          ),
                        ),
                      )
                    }
                  >
                    Draw windows
                  </button>
                  {draw.map((x) => (
                    <button
                      key={x.start}
                      type="button"
                      onClick={() => {
                        span([x.start, x.end]);
                        title(preset + ' · seed ' + seed + ' · ' + x.start);
                      }}
                    >
                      {x.start}–{x.end}
                    </button>
                  ))}
                </details>
              )}
              <p>
                {secs(duration * 1e6)} · {clock?.flags.length} timing warnings{' '}
                {op === 'count' && ' · ' + Math.max(0, Math.ceil((duration - first) / step)) + ' observations'}
              </p>
              <small>
                Registration locks this source and site day to one split. Verify the date before continuing.
              </small>
              <button className="primary" disabled={busy || !clock || a >= b}>
                <Plus />
                {data ? 'Open samples' : 'Start assignment'}
              </button>
            </>
          )}
          {err && <p role="alert">{err}</p>}
        </form>
        <section>
          {!data && <Pool base={base} />}
          <h2 style={{ marginTop: 16 }}>Saved work</h2>
          {!data && (
            <small>
              Share one common exercise first. Double review marks a random 10% sample based on the assignment ID.
            </small>
          )}
          {list
            .filter(
              (x) =>
                (x.truth.protocol.mode === 'dataset') === data ||
                (data && x.frozen && x.truth.protocol.mode === 'event' && x.truth.source.partition === 'train'),
            )
            .map((x) => (
              <button
                className="litem"
                disabled={busy}
                key={x.id}
                onClick={() => {
                  if (x.vid !== vid) setClock(undefined);
                  video(x.vid);
                  open(x);
                }}
              >
                <b>
                  {x.truth.protocol.name} · {x.truth.reviewer}
                </b>
                {!data && parseInt(x.truth.assignment.slice(0, 8), 16) % 10 === 0 && ' · Double review'}
                <small>
                  {x.truth.source.file} · {x.frozen ? 'Frozen' : 'Draft'} · v{x.truth.protocol.version} ·{' '}
                  {x.truth.labels.length} marks
                </small>
              </button>
            ))}
          {!data && v && (
            <div className="lcard">
              <h3>Open an offline package</h3>
              <p>
                Select the matching recording and enter your reviewer ID first. The original recording is verified
                locally.
              </p>
              <input
                aria-label="Import assignment or truth"
                disabled={busy || !reviewer}
                type="file"
                accept=".zip"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  e.target.value = '';
                  void run(async () => {
                    const body = new FormData();
                    body.append('file', file);
                    body.append('reviewer', reviewer);
                    open(await api<Task>(url + '/import', { method: 'POST', body }));
                  });
                }}
              />
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
