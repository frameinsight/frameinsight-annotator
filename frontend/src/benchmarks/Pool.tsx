import { useState } from 'react';
import { post, api } from '../api';
import { download, secs } from './model';
type Row = { id: string; description: string };
type Report = { metrics: Record<string, Record<string, number | null>>; exposure_us: number };
export function Pool({ base }: { base: string }) {
  const [runs, set] = useState<Row[]>([]),
    [ids, select] = useState<string[]>([]),
    [report, show] = useState<Report>(),
    [err, error] = useState('');
  return (
    <details
      className="lcard"
      onToggle={(e) => {
        if (e.currentTarget.open)
          api<Row[]>(base + '/reports')
            .then(set)
            .catch((e) => error(String(e)));
      }}
    >
      <summary>Combine clip scores</summary>
      <p>Select independent crossing or count runs with the same measurement and model settings.</p>
      {runs.map((row) => (
        <label key={row.id} style={{ display: 'block' }}>
          <input
            type="checkbox"
            checked={ids.includes(row.id)}
            onChange={(e) => {
              select(e.target.checked ? [...ids, row.id] : ids.filter((id) => id !== row.id));
              show(undefined);
            }}
          />{' '}
          {row.description}
        </label>
      ))}
      <button
        type="button"
        disabled={ids.length < 2}
        onClick={() => {
          error('');
          post<Report>(base + '/reports/pool', ids)
            .then(show)
            .catch((e) => error(String(e)));
        }}
      >
        Combine {ids.length} runs
      </button>
      {err && <p role="alert">{err}</p>}
      {report && (
        <>
          <p>{secs(report.exposure_us)} reviewed</p>
          {Object.entries(report.metrics).map(([key, row]) => (
            <details key={key} open={key === 'total'}>
              <summary>{key}</summary>
              <div className="lmetrics">
                {Object.entries(row).map(([k, v]) => (
                  <span key={k}>
                    {k} · {v == null ? 'N/A' : +v.toFixed(4)}
                  </span>
                ))}
              </div>
            </details>
          ))}
          <button onClick={() => download('pooled.json', report)}>Save pooled report</button>
        </>
      )}
    </details>
  );
}
