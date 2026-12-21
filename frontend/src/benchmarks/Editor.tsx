import { Team } from './Team';
import { useEffect, useState, useRef } from 'react';
import { get, set, del } from 'idb-keyval';
import { ArrowLeft, ChevronLeft, ChevronRight, Play, Pause, Undo2, Redo2 } from 'lucide-react';
import { post } from '../api';
import type { Video } from '../types';
import { clamp } from '../geometry';
import {
  download,
  type Task,
  type Clock,
  type Truth,
  type Mark,
  type Protocol,
  type Target,
  uuid,
  secs,
  cover,
  target,
  nearest,
} from './model';
import { Player } from './Player';
import { Results } from './Results';
import { Measure } from './Measure';
export type Panel = {
  t: Truth;
  c: Clock;
  f: number;
  active: string;
  change: (m: Partial<Truth>) => void;
  jump: (f: number) => void;
  edit: (m: Mark, v?: Partial<Mark>) => void;
};
export default function Editor({
  task,
  c,
  v,
  back,
  open,
  list,
}: {
  task: Task;
  c: Clock;
  v: Video;
  back: () => void;
  open: (x: Task) => void;
  list: Task[];
}) {
  const url = '/lab/tasks/' + task.id,
    key = 'benchmark:' + task.id;
  const [freezing, freezeUI] = useState(false);
  const [doc, saveDoc] = useState(task),
    [t, setT] = useState(task.truth),
    [err, error] = useState(''),
    [saving, busy] = useState(false),
    [loaded, load] = useState(false),
    [retry, tick] = useState(0);
  const p = t.protocol,
    locked = doc.locked || doc.sealed || doc.frozen,
    dirty = doc.truth !== t;
  const [f, go] = useState(clamp(Number(localStorage.getItem(key)), p.start, p.end - 1)),
    [ready, shown] = useState(-1),
    [playing, play] = useState(false),
    [speed, rate] = useState(1);
  const [id, select] = useState(p.targets[0].id),
    [hide, toggle] = useState(false),
    [group, size] = useState(1),
    [role, setRole] = useState('unknown');
  const [start, from] = useState(p.start),
    [end, to] = useState(p.end),
    [reason, why] = useState(''),
    [keys, bind] = useState(localStorage.getItem('lab:keys') || 'iou');
  const sel = p.targets.find((x) => x.id === id) || p.targets[0],
    active = sel.id;
  const undo = useRef<Truth[]>([]),
    redo = useRef<Truth[]>([]),
    latest = useRef(t);
  useEffect(() => {
    let live = true;
    void post('/videos/' + v.id + '/frame-cache/prepare')
      .then((x) => {
        if (x.rebuilding) error('Preparing frames. Reopen after indexing finishes.');
      })
      .catch((e) => error(String(e)));
    get<{ revision: number; truth: Truth }>(key)
      .then((row) => {
        if (!live) return;
        if (row && !doc.frozen && row.revision === doc.revision) {
          setT(row.truth);
          latest.current = row.truth;
        } else if (row && JSON.stringify(row.truth) !== JSON.stringify(doc.truth))
          error('Another revision exists. The unsaved draft was kept separately. Resolve it before editing.');
        load(true);
      })
      .catch((e) => error(String(e)));
    return () => {
      live = false;
    };
  }, []);
  function push(next: Truth) {
    if (next.protocol !== t.protocol) next = { ...next, protocol: { ...next.protocol, version: p.version + 1 } };
    latest.current = next;
    setT(next);
    error('');
    void set(key, { revision: doc.revision, truth: next }).catch((e) => error(String(e)));
  }
  function change(a: Partial<Truth>) {
    if (doc.frozen || !loaded || freezing) return;
    undo.current = [...undo.current.slice(-49), t];
    redo.current = [];
    push({ ...t, ...a });
  }
  function history(forward = false) {
    if (freezing || doc.frozen) return;
    const [a, b] = forward ? [redo, undo] : [undo, redo];
    const next = a.current.pop();
    if (next) {
      b.current.push(t);
      push(next);
    }
  }
  async function persist(freeze = false) {
    busy(true);
    freezeUI(freeze);
    error('');
    try {
      const out = await post<Task>(url, { revision: doc.revision, truth: t, freeze });
      saveDoc(out);
      if (latest.current === t) {
        setT(out.truth);
        latest.current = out.truth;
        await del(key);
      } else await set(key, { revision: out.revision, truth: latest.current });
      if (freeze) {
        undo.current = [];
        redo.current = [];
        play(false);
      }
    } catch (e) {
      error(String(e));
    } finally {
      busy(false);
      freezeUI(false);
    }
  }
  useEffect(() => {
    if (!dirty || saving || err || !loaded) return;
    const timer = setTimeout(() => void persist(), 200);
    return () => clearTimeout(timer);
  }, [dirty, saving, err, t, loaded, retry]);
  function jump(n: number) {
    play(false);
    go(clamp(n, p.start, p.end - 1));
  }
  useEffect(() => {
    localStorage.setItem(key, String(f));
    if (!playing || ready !== f) return;
    if (f === p.end - 1) {
      play(false);
      return;
    }
    const timer = setTimeout(
      () => go(f + 1),
      Math.max(1, ((c.times[f + 1] ?? 0) - (c.times[f] ?? 0)) / 1000 / speed),
    );
    return () => clearTimeout(timer);
  }, [playing, ready, f, speed]);
  function edit(m: Mark, v?: Partial<Mark>) {
    change({
      labels: v
        ? t.labels.map((x) => (x.id === m.id ? { ...m, ...v } : x))
        : t.labels.filter((x) => x.id !== m.id),
    });
  }
  function mark(direction: string) {
    if (ready < 0 || (ready !== f && !playing) || doc.frozen || !loaded) return;
    const gid = group > 1 ? uuid() : undefined;
    change({
      labels: [
        ...t.labels,
        ...Array.from({ length: group }, () => ({
          id: uuid(),
          direction,
          frame: ready,
          target: active,
          status: 'observed',
          group: gid,
          role,
        })),
      ],
    });
    size(1);
  }
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (
        e.repeat ||
        (e.target as HTMLElement).closest('input,select,textarea,[contenteditable]') ||
        document.querySelector('[role="dialog"]')
      )
        return;
      if (e.key === ' ' && !(e.target as HTMLElement).closest('button')) play(!playing);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') jump(f + (e.key === 'ArrowLeft' ? -1 : 1));
      else if ((e.ctrlKey || e.metaKey) && e.key === 'z') history(e.shiftKey);
      else if (!e.ctrlKey && !e.metaKey && p.mode === 'event' && keys.includes(e.key.toLowerCase()))
        mark(['IN', 'OUT', 'UNSURE'][keys.indexOf(e.key.toLowerCase())]);
      else return;
      e.preventDefault();
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });
  function layout(v: Partial<Protocol>) {
    change({ protocol: { ...p, ...v } });
  }
  function adjust(v: Partial<Target>) {
    if (
      v.points &&
      t.labels.some((x) => x.target === active) &&
      !confirm(
        'This changes the layout for ' +
          t.labels.filter((x) => x.target === active).length +
          ' marks. Review them against the new layout?',
      )
    )
      return;
    change({
      protocol: { ...p, targets: p.targets.map((x) => (x.id === active ? { ...x, ...v } : x)) },
      ...(v.points ? { windows: [] } : {}),
    });
  }
  const panel = { t, c, f, active, change, edit, jump };
  const event = p.mode === 'event';
  const pos = (i: number) => ((i - p.start) / (p.end - p.start)) * 100 + '%';
  return (
    <main className="lab work">
      <header>
        <button disabled={dirty || saving} onClick={back}>
          <ArrowLeft />
          Assignments
        </button>
        <h2>{p.name}</h2>
        <span>
          {t.source.camera} · {t.source.partition} · v{p.version}
        </span>
        <small style={{ marginLeft: 'auto' }}>
          {doc.frozen ? 'Frozen' : saving || dirty ? 'Saving…' : 'Saved'}
        </small>
        {!doc.frozen && (
          <>
            <button aria-label="Undo" disabled={!undo.current.length} onClick={() => history()}>
              <Undo2 />
            </button>
            <button aria-label="Redo" disabled={!redo.current.length} onClick={() => history(true)}>
              <Redo2 />
            </button>
            {!doc.locked && (
              <button
                disabled={dirty || saving}
                onClick={() => {
                  if (confirm('Lock this layout and download a blind assignment without labels?')) {
                    busy(true);
                    freezeUI(true);
                    void fetch('/api' + url + '/export?assignment=true')
                      .then(async (r) => {
                        if (!r.ok) throw Error((await r.json()).detail);
                        download('benchmark-assignment.zip', await r.blob());
                        saveDoc({ ...doc, sealed: true });
                        undo.current = [];
                        redo.current = [];
                      })
                      .catch((e) => error(String(e)))
                      .finally(() => {
                        busy(false);
                        freezeUI(false);
                      });
                  }
                }}
              >
                Assignment ZIP
              </button>
            )}
            <button className="primary" disabled={saving || dirty || !loaded} onClick={() => void persist(true)}>
              Validate & freeze
            </button>
          </>
        )}
        {doc.frozen && (
          <>
            <a href={'/api' + url + '/export'}>Truth ZIP</a>
            <button
              onClick={() => {
                const reviewer = prompt('Reviewer ID for new revision', t.reviewer);
                if (reviewer)
                  post<Task>(url + '/revise?reviewer=' + encodeURIComponent(reviewer))
                    .then(open)
                    .catch((e) => error(String(e)));
              }}
            >
              New revision
            </button>
          </>
        )}
      </header>
      {err && (
        <div role="alert">
          {err}{' '}
          <button
            onClick={() => {
              error('');
              tick(retry + 1);
            }}
          >
            Dismiss / retry
          </button>
          {dirty && (
            <button
              onClick={() => {
                if (confirm('Discard local unsaved edits and reload the saved task?')) {
                  void del(key);
                  back();
                }
              }}
            >
              Discard local changes
            </button>
          )}
        </div>
      )}
      <div className="lbody">
        <section className="lmain">
          <nav>
            {p.targets.map((x) => (
              <button key={x.id} className={active === x.id ? 'picked' : ''} onClick={() => select(x.id)}>
                {x.name}
              </button>
            ))}
            {!locked && (
              <button
                onClick={() => {
                  const name = prompt('Target name');
                  if (name) {
                    const x = target(name);
                    layout({ targets: [...p.targets, x] });
                    select(x.id);
                  }
                }}
              >
                + Target
              </button>
            )}
            <button onClick={() => toggle(!hide)}>{hide ? 'Show' : 'Hide'} labels</button>
          </nav>
          <Player
            v={v}
            f={f}
            ready={shown}
            targets={p.targets}
            active={active}
            hide={hide}
            apply={
              locked
                ? undefined
                : (points) => {
                    if (!event || points.length <= 2) adjust({ points });
                  }
            }
          />
          <div className="ltrack">
            {t.windows.map((w) => (
              <i
                key={w.start}
                title={w.status}
                style={{
                  left: pos(w.start),
                  width: pos(p.start + w.end - w.start),
                  background: w.status === 'reviewed' ? '#247760' : '#803b44',
                }}
              />
            ))}
            {t.labels
              .filter((m) => m.target === active)
              .map((m) => (
                <i
                  key={m.id}
                  title={m.direction || String(m.value ?? m.status)}
                  style={{
                    left: pos(m.frame),
                    width: m.end ? pos(p.start + m.end - m.frame) : 3,
                    background:
                      m.status !== 'observed' || m.direction === 'UNSURE'
                        ? '#f37868'
                        : m.direction === 'OUT'
                          ? '#ffbd55'
                          : '#67e6c9',
                  }}
                />
              ))}
            <input
              aria-label="Seek"
              type="range"
              min={p.start}
              max={p.end - 1}
              value={f}
              onChange={(e) => jump(+e.target.value)}
            />
          </div>
          <nav>
            <button aria-label="Previous" onClick={() => jump(f - 1)}>
              <ChevronLeft />
            </button>
            <button aria-label="Play or pause" onClick={() => play(!playing)}>
              {playing ? <Pause /> : <Play />}
            </button>
            <button aria-label="Next" onClick={() => jump(f + 1)}>
              <ChevronRight />
            </button>
            <input aria-label="Frame" type="number" value={f} onChange={(e) => jump(+e.target.value)} />
            <b>{secs(c.times[f])}</b>
            <small>of {secs(c.end)}</small>
            <select aria-label="Playback speed" value={speed} onChange={(e) => rate(+e.target.value)}>
              {[0.25, 0.5, 1, 2].map((x) => (
                <option value={x} key={x}>
                  {x}×
                </option>
              ))}
            </select>
            <button onClick={() => jump(nearest(c, (c.times[f] || 0) - 3000000))}>−3 s</button>
            <button onClick={() => jump(nearest(c, (c.times[f] || 0) + 3000000))}>+3 s</button>
          </nav>
        </section>
        <aside>
          {doc.frozen && <Team doc={doc} list={list} open={open} jump={jump} />}
          {doc.frozen && <Results {...panel} doc={doc} list={list} />}
          <fieldset disabled={doc.frozen || !loaded}>
            {!locked && (
              <details open={!sel.points.length && event}>
                <summary>Layout & rules</summary>
                <label>
                  Target name
                  <input value={sel.name} onChange={(e) => adjust({ name: e.target.value })} />
                </label>
                {event ? (
                  <p>Click two points on the threshold. Drag either endpoint to adjust.</p>
                ) : (
                  <p>Click vertices to outline the region. Drag a vertex to adjust.</p>
                )}
                <nav>
                  {event && <button onClick={() => adjust({ reverse: !sel.reverse })}>Reverse IN</button>}
                  <button onClick={() => adjust({ points: [] })}>Redraw</button>
                  <button
                    onClick={() => {
                      const next = prompt('Normalized [x,y] pairs, 0 to 1', JSON.stringify(sel.points));
                      if (!next) return;
                      try {
                        const points = JSON.parse(next);
                        if (
                          !Array.isArray(points) ||
                          points.some(
                            (x) =>
                              !Array.isArray(x) ||
                              x.length !== 2 ||
                              x.some((n) => typeof n !== 'number' || n < 0 || n > 1),
                          )
                        )
                          throw Error('Use pairs such as [[0,0],[1,1]]');
                        adjust({ points });
                      } catch (e) {
                        error(String(e));
                      }
                    }}
                  >
                    Coordinates
                  </button>
                  <button
                    disabled={p.targets.length === 1 || t.labels.some((x) => x.target === active)}
                    onClick={() => layout({ targets: p.targets.filter((x) => x.id !== active) })}
                  >
                    Remove target
                  </button>
                </nav>
                <textarea aria-label="Rules" value={p.rule} onChange={(e) => layout({ rule: e.target.value })} />
                {!event && (
                  <>
                    <label>
                      Boundary ownership
                      <input value={p.ownership} onChange={(e) => layout({ ownership: e.target.value })} />
                    </label>
                    <label>
                      Absence grace (s)
                      <input
                        type="number"
                        min={0}
                        value={p.grace_s}
                        onChange={(e) => layout({ grace_s: +e.target.value })}
                      />
                    </label>
                  </>
                )}
              </details>
            )}
            <p>{p.rule}</p>
            {event ? (
              <>
                <h2>
                  {sel.name} · {t.labels.filter((m) => m.target === active).length} crossings
                </h2>
                <nav>
                  {['IN', 'OUT', 'UNSURE'].map((d, i) => (
                    <button
                      key={d}
                      disabled={ready < 0 || (ready !== f && !playing)}
                      className={i === 0 ? 'primary' : ''}
                      onClick={() => mark(d)}
                    >
                      {d} <kbd>{keys[i]?.toUpperCase()}</kbd>
                    </button>
                  ))}
                </nav>
                <nav>
                  <label>
                    Group size
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={group}
                      onChange={(e) => size(clamp(+e.target.value, 1, 30))}
                    />
                  </label>
                  <label>
                    Role
                    <select value={role} onChange={(e) => setRole(e.target.value)}>
                      {['unknown', 'staff', 'customer'].map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </label>
                  <button
                    onClick={() => {
                      const k = prompt('Three distinct letter keys for IN, OUT and unsure', keys)?.toLowerCase();
                      if (k && /^[a-z]{3}$/.test(k) && new Set(k).size === 3) {
                        bind(k);
                        localStorage.setItem('lab:keys', k);
                      }
                    }}
                  >
                    Keys
                  </button>
                </nav>
              </>
            ) : (
              <Measure {...panel} locked={!!locked} taskId={task.id} ready={ready === f} />
            )}
            {!doc.frozen && (
              <>
                <h3>Coverage · end excluded</h3>
                <nav>
                  <input aria-label="From" type="number" value={start} onChange={(e) => from(+e.target.value)} />
                  <input aria-label="Until" type="number" value={end} onChange={(e) => to(+e.target.value)} />
                  <button
                    disabled={start >= end || start < p.start || end > p.end}
                    onClick={() =>
                      change({ windows: cover(t.windows, { start, end, status: 'reviewed', reason: '' }) })
                    }
                  >
                    Mark reviewed
                  </button>
                </nav>
                <details>
                  <summary>Exclude a gap</summary>
                  <input placeholder="Reason" value={reason} onChange={(e) => why(e.target.value)} />
                  <nav>
                    {['missing', 'excluded'].map((status) => (
                      <button
                        key={status}
                        disabled={!reason.trim() || start >= end || start < p.start || end > p.end}
                        onClick={() => change({ windows: cover(t.windows, { start, end, status, reason }) })}
                      >
                        {status}
                      </button>
                    ))}
                  </nav>
                </details>
                <label>
                  Review notes
                  <input value={t.decision} onChange={(e) => change({ decision: e.target.value })} />
                </label>
              </>
            )}
          </fieldset>
          {!t.windows.length && <small>Unreviewed · confirm even when empty</small>}
          {t.windows.map((w) => (
            <p key={w.start}>
              {w.start} – {w.end} · {w.status} {w.reason}
            </p>
          ))}
          {c.flags
            .filter((x) => x.frame >= p.start && x.frame < p.end)
            .map((x) => (
              <button
                key={x.frame}
                onClick={() => {
                  jump(x.frame);
                  from(Math.max(p.start, x.frame - 1));
                  to(Math.min(p.end, x.frame + 1));
                }}
              >
                {x.reason} · {x.frame}
              </button>
            ))}
          {event &&
            t.labels
              .slice()
              .reverse()
              .map((m) => (
                <div className="lmark" key={m.id}>
                  <nav>
                    <button onClick={() => jump(m.frame)}>
                      {p.targets.find((x) => x.id === m.target)?.name} · {secs(c.times[m.frame])}
                    </button>
                    <select
                      disabled={doc.frozen}
                      value={m.direction}
                      onChange={(e) => edit(m, { direction: e.target.value })}
                    >
                      {['IN', 'OUT', 'UNSURE'].map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                    {!doc.frozen && (
                      <>
                        <button disabled={m.frame <= p.start} onClick={() => edit(m, { frame: m.frame - 1 })}>
                          −1
                        </button>
                        <button disabled={m.frame >= p.end - 1} onClick={() => edit(m, { frame: m.frame + 1 })}>
                          +1
                        </button>
                        <button aria-label="Delete crossing" onClick={() => edit(m)}>
                          ×
                        </button>
                      </>
                    )}
                  </nav>
                  <small>
                    {!doc.frozen ? (
                      <select
                        aria-label="Crossing role"
                        value={m.role}
                        onChange={(e) => edit(m, { role: e.target.value })}
                      >
                        {['staff', 'customer', 'unknown'].map((x) => (
                          <option key={x}>{x}</option>
                        ))}
                      </select>
                    ) : (
                      m.role
                    )}{' '}
                    {m.group ? ' · group' : ''}{' '}
                    {t.labels.some(
                      (x) =>
                        x.id !== m.id &&
                        x.target === m.target &&
                        x.direction === m.direction &&
                        Math.abs(x.frame - m.frame) <= 2 &&
                        (!x.group || m.group !== x.group),
                    )
                      ? ' · Check duplicate'
                      : ''}
                  </small>
                </div>
              ))}
        </aside>
      </div>
    </main>
  );
}
