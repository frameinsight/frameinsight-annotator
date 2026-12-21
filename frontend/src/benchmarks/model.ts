export const uuid = () => crypto.randomUUID();
export const secs = (n: number | null) => (n == null ? 'Missing' : (n / 1e6).toFixed(3) + ' s');
export type Point = [number, number];
export type Target = { id: string; name: string; points: Point[]; reverse: boolean };
export const target = (name: string): Target => ({ id: uuid(), name, points: [], reverse: false });
export type Source = {
  sha256: string;
  file: string;
  site: string;
  camera: string;
  session: string;
  start: string;
  timezone: string;
  partition: string;
  origin: string;
  purpose: string;
  approved: boolean;
  uncertainty_ms: number;
};
export type Protocol = {
  id: string;
  version: number;
  name: string;
  mode: string;
  preset: string;
  rule: string;
  start: number;
  end: number;
  first_us: number;
  step_us: number;
  ownership: string;
  grace_s: number;
  targets: Target[];
};
export type Mark = {
  id: string;
  frame: number;
  target: string;
  direction?: string;
  group?: string;
  role?: string;
  status: string;
  track?: string;
  requested_us?: number;
  value?: number | string | null;
  end?: number;
  person?: string;
  partial_start?: boolean;
  partial_end?: boolean;
  note?: string;
};
export type Range = { start: number; end: number; status: string; reason: string };
export type Truth = {
  assignment: string;
  parent: string;
  protocol: Protocol;
  source: Source;
  reviewer: string;
  labels: Mark[];
  windows: Range[];
  decision: string;
};
export type Task = {
  id: string;
  vid: string;
  revision: number;
  truth: Truth;
  locked: boolean;
  sealed?: boolean;
  frozen: boolean;
  submission: string;
  snapshot: string;
};
export type Clock = {
  times: (number | null)[];
  flags: { frame: number; reason: string }[];
  end: number;
  registered: Partial<Source> | null;
};
export const presets: Record<string, [string, string, string]> = {
  'Door crossings': [
    'event',
    'Entrance',
    'Mark each ground position crossing the line. Count all roles. Ignore turn-backs before the line.',
  ],
  'Zone count': ['count', 'Zone', 'Count everyone inside at the requested instant.'],
  'Queue length': ['count', 'Queue', 'Count people waiting. Exclude passersby.'],
  'Queue region': ['count', 'Region', 'Count everyone inside the region, including passersby.'],
  'Seated count': ['count', 'Table', 'Count seated people only. Exclude bags, standing guests and serving staff.'],
  'Table availability': ['count', 'Table', 'Record free, occupied or held. Bags without guests indicate held.'],
  'Kitchen staffing': ['state', 'Kitchen', 'Count verified staff inside. Use unknown when uncertain.'],
  'Kitchen occupancy': ['state', 'Kitchen', 'Count all people inside, including visitors.'],
  'Table sessions': [
    'state',
    'Table',
    'Use party IDs for sessions and separate person IDs for seated stays. End on party departure.',
  ],
  'Queue visits': ['state', 'Queue', 'From arrival to service, abandonment or departure. Use a visit ID.'],
  Visits: ['state', 'Entrance', 'Mark entry to exit using an anonymous visit ID.'],
  'Opening hours': [
    'state',
    'Site',
    'Mark first arrival to last departure separately for staff and customers. Record the schedule here.',
  ],
  'Stream health': ['state', 'Camera', 'Record healthy, offline, frozen, obstructed or degraded.'],
  'Custom event': ['event', 'Line', 'Define IN and OUT.'],
  'Custom count': ['count', 'Region', 'Define inclusion.'],
  'Custom interval': ['state', 'Channel', 'Define states.'],
  'Training samples': ['dataset', 'Sample', 'Only approved original training sources.'],
};
export function nearest(c: Clock, t: number) {
  let best = 0,
    d = Infinity;
  c.times.forEach((v, i) => {
    if (v != null && Math.abs(v - t) < d) {
      best = i;
      d = Math.abs(v - t);
    }
  });
  return best;
}
export function cover(windows: Range[], w: Range) {
  return [
    ...windows.flatMap((x) =>
      x.end <= w.start || x.start >= w.end
        ? [x]
        : [
            ...(x.start < w.start ? [{ ...x, end: w.start }] : []),
            ...(x.end > w.end ? [{ ...x, start: w.end }] : []),
          ],
    ),
    w,
  ].sort((a, b) => a.start - b.start);
}
export function download(name: string, data: Blob | object) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(
    data instanceof Blob ? data : new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
