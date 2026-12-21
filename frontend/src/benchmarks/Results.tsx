import { useEffect, useState } from 'react';
import { api, post } from '../api';
import { type Task, nearest, secs, download } from './model';
import type { Panel } from './Editor';
type Difference = {
  at_us: number;
  result: string;
  direction?: string;
  target: string;
  delta_us?: number;
  detail?: string;
};
type Run = {
  id: string;
  predictions: { model: string };
  report: { metrics: Record<string, Record<string, number | null>>; errors: Difference[]; exposure_us?: number };
};
export function Results({ doc, t, c, jump, list }: Panel & { doc: Task; list: Task[] }) {
  const url = '/lab/tasks/' + doc.id;
  const [runs, set] = useState<Run[]>([]),
    [i, pick] = useState(0),
    [err, error] = useState(''),
    [filter, show] = useState('all'),
    [dir, side] = useState(''),
    [delta, offset] = useState(0),
    [cur, index] = useState(0);
  useEffect(() => {
    api<Run[]>(url + '/runs')
      .then(set)
      .catch((e) => error(String(e)));
  }, [url]);
  const r = runs[i]?.report,
    rows =
      r?.errors.filter(
        (x) =>
          (filter === 'all' || x.result === filter) &&
          (!dir || dir === x.direction) &&
          Math.abs(x.delta_us || 0) >= delta * 1000,
      ) || [];
  function seek(n: number) {
    const j = (n + rows.length) % rows.length;
    if (rows[j]) {
      index(j);
      jump(nearest(c, rows[j].at_us));
    }
  }
  return (
    <section className="lcard">
      <h2>Score predictions</h2>
      <button
        onClick={() =>
          api(url + '/template')
            .then((x) => download('predictions.json', x))
            .catch((e) => error(String(e)))
        }
      >
        Prediction template
      </button>
      <label>
        Load prediction JSON
        <input
          type="file"
          accept=".json"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            e.target.value = '';
            try {
              if (f.size > 33554432) throw Error('Use runs below 32 MiB');
              const x = await post<Run>(url + '/runs', JSON.parse(await f.text()));
              set([x, ...runs]);
              pick(0);
              error('');
            } catch (ex) {
              error(String(ex));
            }
          }}
        />
      </label>
      {err && <p role="alert">{err}</p>}
      {r && (
        <>
          <select aria-label="Run" value={i} onChange={(e) => pick(+e.target.value)}>
            {runs.map((x, j) => (
              <option value={j} key={x.id}>
                {x.predictions.model} · {x.id.slice(0, 6)}
              </option>
            ))}
          </select>
          {r.exposure_us != null && <small>Reviewed · {secs(r.exposure_us)}</small>}
          {Object.entries(r.metrics)
            .filter(([k]) => !k.startsWith('clip/'))
            .map(([k, m]) => (
              <details key={k} open={k === 'total'}>
                <summary>{t.protocol.targets.find((x) => 'target/' + x.id === k)?.name || k}</summary>
                <div className="lmetrics">
                  {Object.entries(m).map(([label, v]) => (
                    <span key={label}>
                      {label.replaceAll('_', ' ')} <b>{v == null ? 'N/A' : +v.toFixed(4)}</b>
                    </span>
                  ))}
                </div>
              </details>
            ))}
          <nav>
            <select aria-label="Filter" value={filter} onChange={(e) => show(e.target.value)}>
              {Array.from(new Set(['all', ...r.errors.map((x) => x.result)])).map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            {t.protocol.mode === 'event' && (
              <>
                <select aria-label="Direction" value={dir} onChange={(e) => side(e.target.value)}>
                  <option value="">Both</option>
                  <option>IN</option>
                  <option>OUT</option>
                </select>
                <label>
                  Min |ms|
                  <input type="number" value={delta} min={0} onChange={(e) => offset(+e.target.value)} />
                </label>
              </>
            )}
          </nav>
          <nav>
            <button onClick={() => seek(cur - 1)}>Previous</button>
            {rows.length} results<button onClick={() => seek(cur + 1)}>Next</button>
          </nav>
          <div style={{ maxHeight: 180, overflow: 'auto' }}>
            {rows.map((x, j) => (
              <button key={j} className={cur === j ? 'picked' : ''} onClick={() => seek(j)}>
                {secs(x.at_us)} · {x.result} {x.direction}{' '}
                {t.protocol.targets.find((a) => a.id === x.target)?.name}{' '}
                {x.delta_us != null ? (x.delta_us >= 0 ? '+' : '') + x.delta_us / 1000 + ' ms' : x.detail}
              </button>
            ))}
          </div>
          <button onClick={() => download('score.json', runs[i])}>Save report</button>
        </>
      )}
    </section>
  );
}
