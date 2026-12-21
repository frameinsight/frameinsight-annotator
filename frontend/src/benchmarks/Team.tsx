import { useState } from 'react';
import { post, api } from '../api';
import { type Mark, type Task, secs } from './model';
type Comparison = {
  shared_us: number;
  coverage_changed: boolean;
  targets: {
    name: string;
    target: string;
    agreement: number | null;
    disagree: number;
    left: Mark[];
    right: Mark[];
    events?: { f1: number | null };
  }[];
};
const percent = (x: number | null) => (x == null ? 'N/A' : (x * 100).toFixed(1) + '%');
export function Team({
  list,
  doc,
  open,
  jump,
}: {
  list: Task[];
  doc: Task;
  open: (x: Task) => void;
  jump: (i: number) => void;
}) {
  const matches = list.filter(
    (x) =>
      x.frozen &&
      x.id !== doc.id &&
      x.truth.assignment === doc.truth.assignment &&
      x.truth.parent === doc.truth.parent,
  );
  const [other, pick] = useState(''),
    [data, show] = useState<Comparison>(),
    [chosen, set] = useState<string[]>([]),
    [err, error] = useState('');
  if (!matches.length) return null;
  const url = '/lab/tasks/' + doc.id;
  return (
    <details>
      <summary>Compare reviews · {matches.length}</summary>
      <select
        value={other}
        onChange={(e) => {
          const id = e.target.value;
          pick(id);
          set([]);
          show(undefined);
          error('');
          if (id)
            api<Comparison>(url + '/compare/' + id)
              .then(show)
              .catch((e) => error(String(e)));
        }}
      >
        <option value="">Choose another submission</option>
        {matches.map((x) => (
          <option key={x.id} value={x.id}>
            {x.truth.reviewer} · {x.snapshot.slice(0, 7)}
          </option>
        ))}
      </select>
      {data && (
        <>
          <p>
            Shared review · {secs(data.shared_us)}{' '}
            {data.coverage_changed && ' · Coverage differs. Recheck all windows.'}
          </p>
          {data.targets.map((x) => (
            <section key={x.target}>
              <h3>
                {x.name} · {percent(x.agreement)} exact agreement
              </h3>
              <p>
                {x.disagree} distinct unmatched marks {x.events && ' · F1 ' + percent(x.events.f1)}
              </p>
              <div className="lfields">
                {[x.left, x.right].map((rows, i) => (
                  <div key={i}>
                    <b>{i ? matches.find((x) => x.id === other)?.truth.reviewer : doc.truth.reviewer}</b>
                    {rows.map((m) => (
                      <button key={m.id} onClick={() => jump(m.frame)}>
                        #{m.frame} {m.end ? '– ' + m.end : ''} · {m.direction ?? m.value ?? m.status}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
              <label>
                <input
                  type="checkbox"
                  checked={chosen.includes(x.target)}
                  onChange={(e) =>
                    set(e.target.checked ? [...chosen, x.target] : chosen.filter((k) => k !== x.target))
                  }
                />{' '}
                Use right column for {x.name}
              </label>
            </section>
          ))}
          <button
            onClick={() => {
              const reviewer = prompt('Lead reviewer ID');
              if (!reviewer) return;
              const note = prompt('Decision and remaining differences');
              if (note)
                post<Task>(url + '/decide/' + other, { reviewer, note, use_other: chosen })
                  .then(open)
                  .catch((e) => error(String(e)));
            }}
          >
            Create lead draft
          </button>
        </>
      )}
      {err && <p role="alert">{err}</p>}
    </details>
  );
}
