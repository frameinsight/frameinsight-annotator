import { useState, useEffect } from 'react';
import type { Panel } from './Editor';
import { type Target, type Point, type Mark, target, uuid, secs } from './model';
import { api } from '../api';
import { Intervals } from './Intervals';
type Props = Panel & { locked: boolean; taskId: string; ready: boolean };
export function Measure(props: Props) {
  return props.t.protocol.mode === 'state' ? <Intervals {...props} /> : <Grid {...props} />;
}
function Grid({ t, c, f, change, jump, locked, taskId, ready }: Props) {
  const p = t.protocol,
    url = '/lab/tasks/' + taskId;
  const [schedule, set] = useState<[number, number][]>([]),
    [idx, choose] = useState(0),
    [preview, map] = useState<Target[]>([]),
    [err, error] = useState(''),
    [hint, inspect] = useState('');
  useEffect(() => {
    api<[number, number][]>(url + '/schedule')
      .then((x) => {
        set(x);
        const i = x.findIndex((y) => y[1] === f);
        choose(Math.max(0, i));
      })
      .catch((e) => error(String(e)));
  }, []);
  useEffect(() => {
    inspect('');
  }, [f]);
  const [time, frame] = schedule[idx] || [-1, -1];
  function cell(k: string) {
    return t.labels.find((x) => x.target === k && x.requested_us === time);
  }
  function enter(keys: string[], val: string) {
    const observed = val !== '' && !['unknown', 'missing', 'not visible'].includes(val);
    const value = observed ? (p.preset === 'Table availability' ? val : Number(val)) : null;
    const marks =
      val === ''
        ? []
        : keys.map((k) => ({
            target: k,
            id: cell(k)?.id || uuid(),
            frame,
            requested_us: time,
            status: observed ? 'observed' : val,
            value,
          }));
    change({ labels: [...t.labels.filter((x) => x.requested_us !== time || !keys.includes(x.target)), ...marks] });
  }
  function seek(n: number) {
    if (schedule[n]) {
      choose(n);
      jump(schedule[n][1]);
    }
  }
  const overlap = p.targets.some((a, i) =>
    p.targets
      .slice(0, i)
      .some((b) =>
        [0, 1].every(
          (k) =>
            Math.min(...a.points.map((x) => x[k])) <= Math.max(...b.points.map((x) => x[k])) &&
            Math.min(...b.points.map((x) => x[k])) <= Math.max(...a.points.map((x) => x[k])),
        ),
      ),
  );
  return (
    <>
      {!locked && !t.labels.length && (
        <details>
          <summary>Import normalized regions</summary>
          <input
            type="file"
            accept=".json"
            onChange={async (e) => {
              try {
                const file = e.target.files?.[0];
                if (!file) return;
                if (file.size > 1000000) throw Error('Layout too large');
                const data = JSON.parse(await file.text());
                const rows = Object.entries<Point[]>(data).map(([name, points]) => {
                  if (
                    !Array.isArray(points) ||
                    points.length < 3 ||
                    points.length > 256 ||
                    points.some(
                      (x) =>
                        !Array.isArray(x) ||
                        x.length !== 2 ||
                        x.some((v) => typeof v !== 'number' || v < 0 || v > 1),
                    )
                  )
                    throw Error('Use name → normalized point pairs');
                  return { ...target(name), points };
                });
                if (!rows.length || rows.length > 100) throw Error('Use 1–100 regions');
                map(rows);
                error('');
              } catch (e) {
                error(String(e));
              }
            }}
          />
          {preview.map((x) => (
            <label key={x.id}>
              {x.points.length} vertices
              <input
                defaultValue={x.name}
                onChange={(e) => map(preview.map((y) => (x === y ? { ...x, name: e.target.value } : y)))}
              />
            </label>
          ))}
          {!!preview.length && (
            <button
              onClick={() => {
                change({ protocol: { ...p, targets: preview } });
                map([]);
              }}
            >
              Apply layout
            </button>
          )}
        </details>
      )}
      {overlap && <small>Possible overlap · define boundary ownership in Layout.</small>}
      <h2>
        Observation {idx + 1} / {schedule.length}
      </h2>
      <p>
        Requested {secs(time)} · frame {frame} · {secs(c.times[frame])}
      </p>
      <nav>
        <button disabled={!idx} onClick={() => seek(idx - 1)}>
          Previous
        </button>
        <button onClick={() => seek(idx)}>Go to sample</button>
        <button disabled={idx + 1 >= schedule.length} onClick={() => seek(idx + 1)}>
          Next sample
        </button>
      </nav>
      <fieldset disabled={!ready || frame !== f}>
        {p.targets.map((x) => {
          const m = cell(x.id),
            availability = p.preset === 'Table availability';
          return (
            <div className="lmark" key={x.id}>
              <h3>
                {x.name} · {m ? (m.value ?? m.status) : 'unreviewed'}
              </h3>
              <nav>
                {(availability ? ['free', 'occupied', 'held'] : ['0', '1', '2', '3']).map((k) => (
                  <button key={k} onClick={() => enter([x.id], k)}>
                    {k}
                  </button>
                ))}
                {!availability && (
                  <input
                    aria-label={x.name + ' count'}
                    type="number"
                    min={0}
                    value={m?.value ?? ''}
                    onChange={(e) => enter([x.id], e.target.value)}
                  />
                )}
                <select
                  aria-label={x.name + ' status'}
                  value={m?.status || ''}
                  onChange={(e) => enter([x.id], e.target.value)}
                >
                  <option value="">Blank</option>
                  <option disabled>observed</option>
                  <option>unknown</option>
                  <option>not visible</option>
                  <option>missing</option>
                </select>
              </nav>
            </div>
          );
        })}
        <button
          onClick={() =>
            enter(
              p.targets.map((x) => x.id),
              p.preset === 'Table availability' ? 'free' : '0',
            )
          }
        >
          All empty
        </button>
        {t.source.partition === 'train' && !locked && (
          <button
            onClick={() =>
              api<{ name: string; counts: Record<string, number | null>; unique: number | null }[]>(
                url + '/inspect/' + f,
              )
                .then((rows) =>
                  inspect(
                    rows
                      .map(
                        (x) =>
                          x.name +
                          ' · ' +
                          Object.entries(x.counts)
                            .map(([k, v]) => k + ' ' + (v ?? 'missing'))
                            .join(', ') +
                          ' · unique ' +
                          (x.unique ?? 'ambiguous links or gaps') +
                          (p.targets.length === 1 && x.unique != null && cell(p.targets[0].id)?.value !== x.unique
                            ? ' · check difference'
                            : ''),
                      )
                      .join(' / '),
                  ),
                )
                .catch((e) => error(String(e)))
            }
          >
            Check linked tracks
          </button>
        )}
      </fieldset>
      {hint && <p>{hint}</p>}
      {err && <p role="alert">{err}</p>}
    </>
  );
}
