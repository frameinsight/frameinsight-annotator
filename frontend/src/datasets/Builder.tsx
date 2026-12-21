import { useState, useEffect } from 'react';
import type { Task, Source } from '../benchmarks/model';
import { download } from '../benchmarks/model';
import { SourceFields, blank } from '../benchmarks/Lab';
import { api, post } from '../api';
import { ArrowLeft } from 'lucide-react';
import type { Project } from '../types';
type Review = {
  reviewer: string;
  label: string;
  interpolated: boolean;
  exhaustive: boolean;
  evidence: string;
  reference: string;
};
type Sample = {
  id: string;
  frame: number;
  source: Source;
  image?: string;
  rect?: number[];
  width: number;
  height: number;
  attributes?: Record<string, unknown>;
  label: string;
  category: string;
  number?: number;
  blocked: string;
  interpolated?: boolean;
  boxes?: { box: number[]; category: string }[];
  review?: Review;
  approval?: string;
};
const kinds = ['classification', 'crops', 'yolo', 'mot', 'coco'];
function photo(x: Sample, pid: string, shown: (id: string) => void, doc?: Task) {
  const url = doc
    ? '/api/videos/' + doc.vid + '/frames/' + x.frame
    : '/api/datasets/' + pid + '/images/' + x.image;
  const loaded = { onLoad: () => shown(x.id), onError: () => shown('error') };
  if (!doc)
    return (
      <img key={x.id} {...loaded} src={url} alt={x.source.file} style={{ maxHeight: '50vh', maxWidth: '100%' }} />
    );
  const [a, b, r, d] = x.rect || [0, 0, x.width, x.height];
  return (
    <svg viewBox={[a, b, r - a, d - b].join(' ')} style={{ width: '100%', height: '45vh', background: '#080909' }}>
      <image key={x.id} {...loaded} href={url} width={x.width} height={x.height} />
      {x.boxes?.map(({ box: [x, y, u, v] }, i) => (
        <rect
          key={i}
          x={x}
          y={y}
          width={u - x}
          height={v - y}
          style={{ fill: 'transparent', stroke: '#66ebca', strokeWidth: 2, vectorEffect: 'non-scaling-stroke' }}
        />
      ))}
    </svg>
  );
}
export default function Builder({ pid, doc, back }: { pid: string; doc?: Task; back: () => void }) {
  const base = '/datasets/' + pid,
    events = doc?.truth.protocol.mode === 'event';
  const [s, source] = useState(blank),
    [samples, set] = useState<Sample[]>([]),
    [i, select] = useState(0),
    [busy, status] = useState(''),
    [error, err] = useState(''),
    [project, store] = useState<Project>();
  const [q, options] = useState({
    task: doc?.id,
    kind: events ? 'events' : 'classification',
    seed: 0,
    cap: 100,
    per_track: 30,
    padding: 0.1,
    minimum: 16,
    every_ms: 1000,
    channel: '',
    attribute: '',
    contains: '',
    allow_heads: false,
    context_s: 3,
  });
  const [seen, shown] = useState('');
  const x = samples[i],
    approved = samples.filter((x) => x.review),
    sourceInfo = doc?.truth.source;
  const [r, review] = useState<Review>({
    reviewer: doc?.truth.reviewer || '',
    label: '',
    interpolated: false,
    exhaustive: false,
    reference: 'ordinary',
    evidence: '',
  });
  const patch = (v: Partial<typeof q>) => {
    options({ ...q, ...v });
    set([]);
    select(0);
  };
  async function run(fn: () => Promise<void>) {
    status('Working…');
    err('');
    try {
      await fn();
    } catch (e) {
      err(String(e));
    } finally {
      status('');
    }
  }
  async function preview() {
    const rows = await post<Sample[]>(base + '/preview', q);
    set(rows);
    select(0);
    if (!rows.length) err('No samples. Import images or choose a different filter.');
  }
  useEffect(() => {
    api<Project>('/projects/' + pid)
      .then(store)
      .catch((e) => err(String(e)));
    void run(async () => {
      if (doc) {
        const result = await post('/videos/' + doc.vid + '/frame-cache/prepare');
        if (result.rebuilding) throw Error('Preparing exact frames. Reopen after indexing.');
      }
      await preview();
    });
  }, []);
  useEffect(() => {
    review(
      (old) =>
        x?.review || {
          ...old,
          label: x?.label || '',
          evidence: '',
          reference: 'ordinary',
          exhaustive: false,
          interpolated: false,
        },
    );
  }, [x]);
  async function approve(accept: boolean) {
    const value = accept ? r : null;
    const out = await post(base + '/review', { ...q, sample: x.id, review: value });
    set(
      samples.map((item) => (item === x ? { ...item, approval: out.approval, review: value || undefined } : item)),
    );
    if (accept) select(Math.min(samples.length - 1, i + 1));
  }
  async function save() {
    const approvals = Object.fromEntries(approved.map((x) => [x.id, x.approval]));
    const res = await fetch('/api' + base + '/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...q, approvals }),
    });
    if (!res.ok) throw Error((await res.json()).detail);
    download('dataset.zip', await res.blob());
  }
  const counts = new Map<string, number>();
  for (const x of samples) {
    const k = [
      x.source.start.slice(0, 10),
      x.source.camera,
      x.review?.label || x.label || x.category || x.boxes?.map((b) => b.category).join(', ') || 'Unlabeled',
    ].join(' · ');
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const fields = Object.values(project?.state.object_types || {}).flatMap((x) => x.fields);
  return (
    <main className="lab">
      <header>
        <button onClick={back}>
          <ArrowLeft />
          Back
        </button>
        <h2>Dataset Builder</h2>
        <small>
          {sourceInfo?.file || 'Images'} · {approved.length} approved / {samples.length} samples
        </small>
        <button
          disabled={!!busy || !approved.length}
          className="primary"
          style={{ marginLeft: 'auto' }}
          onClick={() => run(save)}
        >
          Export approved ZIP
        </button>
      </header>
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="lhome">
        <section className="lcard">
          {x ? (
            <>
              <nav>
                <button disabled={!i} onClick={() => select(i - 1)}>
                  Previous
                </button>
                <span>
                  {i + 1} / {samples.length}
                </span>
                <button disabled={i + 1 >= samples.length} onClick={() => select(i + 1)}>
                  Next
                </button>
                <b>{x.review ? 'Approved' : x.blocked ? 'Rejected' : 'Review'}</b>
              </nav>
              <h3>
                {x.source.file} {doc ? ' · frame ' + x.frame : ''} {x.number ? ' · Track ' + x.number : ''}
              </h3>
              {photo(x, pid, shown, doc)}
              {seen === 'error' && (
                <p role="alert">Image unavailable. Reattach the original or rebuild the video cache.</p>
              )}
              {x.attributes && (
                <p>
                  {Object.entries(x.attributes)
                    .map(([k, v]) => k + ' · ' + v)
                    .join(' / ')}
                </p>
              )}
              {x.blocked ? (
                <p role="alert">{x.blocked}</p>
              ) : (
                <fieldset className="lcard" disabled={!!busy || seen !== x.id}>
                  <div className="lfields">
                    <label>
                      Reviewer ID
                      <input value={r.reviewer} onChange={(e) => review({ ...r, reviewer: e.target.value })} />
                    </label>
                    {!x.boxes && (
                      <label>
                        Label
                        <input
                          list="labels"
                          disabled={events}
                          value={r.label}
                          onChange={(e) => review({ ...r, label: e.target.value })}
                        />
                        <datalist id="labels">
                          {[
                            ...(project?.classes || []),
                            ...fields.flatMap((f) => f.options.map((o) => o.label)),
                            'cap',
                            'bare',
                            'hairnet',
                            'other',
                            'unclear',
                            'unknown',
                            'decline',
                          ].map((v, i) => (
                            <option key={i}>{v}</option>
                          ))}
                        </datalist>
                      </label>
                    )}
                  </div>
                  {!events && !x.boxes && (
                    <details>
                      <summary>Reference for sensitive attributes</summary>
                      <p>Use only approved attributes. Never verify a visual estimate. Omit names.</p>
                      <select value={r.reference} onChange={(e) => review({ ...r, reference: e.target.value })}>
                        {['ordinary', 'unknown', 'decline', 'apparent', 'verified'].map((k) => (
                          <option key={k}>{k}</option>
                        ))}
                      </select>
                      <input
                        placeholder="Reference source"
                        value={r.evidence}
                        onChange={(e) => review({ ...r, evidence: e.target.value })}
                      />
                    </details>
                  )}
                  {x.boxes && (
                    <label>
                      <input
                        type="checkbox"
                        checked={r.exhaustive}
                        onChange={(e) => review({ ...r, exhaustive: e.target.checked })}
                      />{' '}
                      {x.boxes.length
                        ? 'Every relevant object is labeled'
                        : 'I checked the full frame. This is a negative.'}
                    </label>
                  )}
                  {x.interpolated && (
                    <label>
                      <input
                        type="checkbox"
                        checked={r.interpolated}
                        onChange={(e) => review({ ...r, interpolated: e.target.checked })}
                      />{' '}
                      I checked the interpolated boxes
                    </label>
                  )}
                  <nav>
                    <button className="primary" onClick={() => run(() => approve(true))}>
                      Approve & next
                    </button>
                    {x.review && <button onClick={() => run(() => approve(false))}>Remove approval</button>}
                  </nav>
                </fieldset>
              )}
            </>
          ) : (
            <p>
              Preview samples, review each one, then export. Detection and crop labels use existing video boxes.
            </p>
          )}
        </section>
        <section className="lcard">
          {!doc && (
            <details open={!samples.length}>
              <summary>Register images</summary>
              <p>Choose originals from one approved source and recording time.</p>
              <SourceFields source={s} change={source} />
              {['Choose images', 'Choose folder'].map((label, i) => (
                <label key={label}>
                  {label}
                  <input
                    type="file"
                    multiple
                    disabled={!!busy}
                    accept="image/jpeg,image/png,image/webp"
                    {...(i ? { webkitdirectory: '' } : {})}
                    onChange={(e) => {
                      const files = Array.from(e.target.files || []).filter((f) =>
                        /\.(jpe?g|png|webp)$/i.test(f.name),
                      );
                      e.target.value = '';
                      void run(async () => {
                        for (const [j, file] of files.entries()) {
                          status('Importing ' + (j + 1) + ' / ' + files.length);
                          const body = new FormData();
                          body.append('source', JSON.stringify({ ...s, start: s.start + s.timezone }));
                          body.append('file', file);
                          await api(base + '/images', { method: 'POST', body });
                        }
                        await preview();
                      });
                    }}
                  />
                </label>
              ))}
            </details>
          )}
          {doc && !events && (
            <label>
              Export format
              <select
                value={q.kind}
                onChange={(e) => patch({ kind: e.target.value, channel: '', attribute: '', contains: '' })}
              >
                {kinds.map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </label>
          )}
          {doc && !events && q.kind !== 'classification' && (
            <label>
              Box class
              <select value={q.channel} onChange={(e) => patch({ channel: e.target.value })}>
                <option value="">All classes</option>
                {project?.classes?.map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </label>
          )}
          {q.kind === 'crops' && (
            <>
              <label>
                Label from attribute
                <select value={q.attribute} onChange={(e) => patch({ attribute: e.target.value })}>
                  <option value="">Box class</option>
                  {fields.map((x) => (
                    <option key={x.id}>{x.name}</option>
                  ))}
                </select>
              </label>
              <input
                placeholder="Filter attributes"
                value={q.contains}
                onChange={(e) => patch({ contains: e.target.value })}
              />
              <label>
                <input
                  type="checkbox"
                  checked={q.allow_heads}
                  onChange={(e) => patch({ allow_heads: e.target.checked })}
                />{' '}
                Head crops explicitly approved
              </label>
            </>
          )}
          <div className="lfields">
            {(['cap', 'seed', 'every_ms', 'per_track', 'minimum', 'padding', 'context_s'] as const)
              .filter(
                (k) =>
                  k === 'seed' ||
                  k === 'cap' ||
                  (k === 'context_s'
                    ? events
                    : k === 'every_ms'
                      ? doc && !events && q.kind !== 'mot'
                      : q.kind === 'crops'),
              )
              .map((k) => (
                <label key={k}>
                  {
                    {
                      cap: 'Sample limit',
                      seed: 'Seed',
                      every_ms: 'Interval (ms)',
                      per_track: 'Per track',
                      minimum: 'Min pixels',
                      padding: 'Padding ratio',
                      context_s: 'Context (s)',
                    }[k]
                  }
                  <input type="number" value={q[k]} onChange={(e) => patch({ [k]: +e.target.value })} step="any" />
                </label>
              ))}
          </div>
          <button onClick={() => run(preview)} disabled={!!busy}>
            Preview samples
          </button>
          {Array.from(counts).map(([k, n]) => (
            <p key={k}>
              {k} · {n}
            </p>
          ))}
        </section>
      </div>
    </main>
  );
}
