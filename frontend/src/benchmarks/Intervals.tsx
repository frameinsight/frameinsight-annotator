import { useState, useEffect } from 'react';
import type { Panel } from './Editor';
import { type Mark, uuid } from './model';
const choices: Record<string, string[]> = {
  'Table sessions': ['party', 'seated'],
  'Queue visits': ['served', 'abandoned', 'departed'],
  Visits: ['visit'],
  'Opening hours': ['open', 'closed'],
  'Stream health': ['healthy', 'offline', 'frozen', 'obstructed', 'degraded'],
};
export function Intervals({ t, active, change, edit, jump, f, ready }: Panel & { ready: boolean }) {
  const p = t.protocol;
  const [person, who] = useState(''),
    [value, set] = useState(''),
    [err, error] = useState('');
  const people = ['Visits', 'Queue visits', 'Table sessions'].includes(p.preset);
  const rows = t.labels.filter((x) => x.target === active).sort((x, y) => x.frame - y.frame);
  const lane = rows.filter((x) => (x.person || '') === person);
  const current = lane.find((x) => x.frame <= f && x.end! > f);
  function mark(v: number | string | null, status = 'observed') {
    if (!ready || (people && !person.trim())) {
      error('Choose a visit ID and wait for the frame.');
      return;
    }
    const next = lane.find((x) => x.frame > f);
    const row: Mark = {
      frame: f,
      id: uuid(),
      target: active,
      person: person || undefined,
      end: current?.end ?? next?.frame ?? p.end,
      value: v,
      status,
      note: 'open',
    };
    const labels = t.labels.filter((x) => x.id !== current?.id);
    if (current && current.frame < f) labels.push({ ...current, end: f, note: '' });
    change({ labels: [...labels, row] });
    error('');
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        !choices[p.preset] &&
        !e.repeat &&
        /^[012]$/.test(e.key) &&
        !(e.target as HTMLElement).closest('input,textarea,select') &&
        !document.querySelector('[role=dialog]') &&
        !e.ctrlKey &&
        !e.metaKey
      )
        mark(+e.key);
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  return (
    <>
      <h2>{current ? 'Current · ' + (current.value ?? current.status) : 'Start a span'}</h2>
      {people && (
        <label>
          Anonymous visit ID
          <input value={person} onChange={(e) => who(e.target.value)} />
        </label>
      )}
      <nav>
        {(choices[p.preset] || [0, 1, 2]).map((x) => (
          <button key={x} onClick={() => mark(x)}>
            {x}
          </button>
        ))}
        {!choices[p.preset] && (
          <>
            <input
              aria-label="State"
              type={p.preset === 'Custom interval' ? 'text' : 'number'}
              value={value}
              onChange={(e) => set(e.target.value)}
            />
            <button disabled={!value} onClick={() => mark(p.preset === 'Custom interval' ? value : +value)}>
              Set
            </button>
          </>
        )}
        <button onClick={() => mark(null, 'unknown')}>Unknown</button>
        <button onClick={() => mark(null, 'missing')}>Gap</button>
      </nav>
      <nav>
        <button disabled={!current} onClick={() => current && edit(current, { end: f + 1, note: '' })}>
          Close after frame {f}
        </button>
        <button disabled={!current} onClick={() => current && edit(current, { note: '' })}>
          Confirm end {current?.end}
        </button>
      </nav>
      {err && <p role="alert">{err}</p>}
      {rows.map((m) => {
        const next = rows.find(
          (x) => x.frame === m.end && x.person === m.person && x.value === m.value && x.status === m.status,
        );
        return (
          <div className="lmark" key={m.id}>
            <button
              onClick={() => {
                jump(m.frame);
                who(m.person || '');
              }}
            >
              {m.person} · {m.value ?? m.status} · [{m.frame}, {m.end}) {m.note}
            </button>
            <nav>
              <button
                disabled={f >= m.end!}
                onClick={() => {
                  const prev = rows.find((x) => x.end === m.frame && x.person === m.person);
                  change({
                    labels: t.labels.map((x) =>
                      x === prev ? { ...x, end: f } : x === m ? { ...x, frame: f } : x,
                    ),
                  });
                }}
              >
                Move start here
              </button>
              <button
                disabled={f <= m.frame || f >= m.end!}
                onClick={() =>
                  change({
                    labels: [
                      ...t.labels.filter((x) => x !== m),
                      { ...m, end: f, note: '' },
                      { ...m, frame: f, id: uuid() },
                    ],
                  })
                }
              >
                Split
              </button>
              {next && (
                <button
                  onClick={() =>
                    change({
                      labels: [
                        ...t.labels.filter((x) => x !== m && x !== next),
                        { ...m, end: next.end, note: next.note },
                      ],
                    })
                  }
                >
                  Merge
                </button>
              )}
              <button onClick={() => edit(m)}>Delete</button>
            </nav>
            {people && (
              <nav>
                {(['partial_start', 'partial_end'] as const).map((k) => (
                  <label key={k}>
                    <input type="checkbox" checked={!!m[k]} onChange={(e) => edit(m, { [k]: e.target.checked })} />
                    {k.replace('_', ' ')}
                  </label>
                ))}
              </nav>
            )}
          </div>
        );
      })}
    </>
  );
}
