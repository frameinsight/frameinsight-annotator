import type { Answer, AttributeField, ObjectType, TrackAttributes } from './attribute-types';
import { boxKeys, type Project } from './types';

export function answerAt(field: AttributeField, values: TrackAttributes, frame: number): Answer | null {
  const entry = values[field.id];
  if (!entry) return null;
  if ('answer' in entry) return entry.answer;
  const points = entry.changes;
  let lo = 0,
    hi = points.length;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (points[m].frame <= frame) lo = m + 1;
    else hi = m;
  }
  const point = points[lo - 1];
  return point && (field.scope === 'range' || point.frame === frame) ? point.answer : null;
}

export function visibleFields(type: ObjectType, values: TrackAttributes, frame: number) {
  const active = new Map<string, Answer | null>();
  for (const field of type.fields) {
    const condition = field.when;
    if (condition) {
      const parent = active.get(condition.field);
      if (!parent || !('value' in parent) || parent.value !== condition.equals) continue;
    }
    active.set(field.id, answerAt(field, values, frame));
  }
  return type.fields
    .filter((f) => active.has(f.id))
    .map((field) => ({ field, answer: active.get(field.id) ?? null }));
}

// A null range point explicitly ends an answer. Removing the point instead
// restores inheritance from the previous point.
export function writeAnswer(
  values: TrackAttributes,
  field: AttributeField,
  frame: number,
  answer: Answer | null,
  removePoint = false,
) {
  if (field.scope === 'track') {
    if (answer) values[field.id] = { answer };
    else delete values[field.id];
    return;
  }
  const entry = values[field.id];
  const changes = entry && 'changes' in entry ? entry.changes.filter((p) => p.frame !== frame) : [];
  if (!removePoint && (answer || field.scope === 'range')) changes.push({ frame, answer });
  if (changes.length) values[field.id] = { changes: changes.sort((a, b) => a.frame - b.frame) };
  else delete values[field.id];
}

export function nextIncomplete(project: Project, video: string, current: string, frame: number) {
  const byTrack = new Map<string, number[]>();
  for (const row of Object.values(project.state.observations)) {
    if (row.video_id !== video || !boxKeys(row).length) continue;
    const frames = byTrack.get(row.identity_uuid) || [];
    frames.push(row.frame_index);
    byTrack.set(row.identity_uuid, frames);
  }
  const ids = [...byTrack.keys()].sort(
    (a, b) => (project.state.identities[a].person_id || 0) - (project.state.identities[b].person_id || 0),
  );
  const start = ids.indexOf(current) + 1;
  for (const id of [...ids.slice(start), ...ids.slice(0, start)]) {
    const track = project.state.identities[id];
    const type = project.state.object_types?.[track.object_type_id || ''];
    if (type && !type.fields.some((f) => f.required)) continue;
    const frames = byTrack.get(id)!.sort((a, b) => a - b);
    const index = id === current ? frames.findIndex((n) => n > frame) : 0;
    for (const n of index > 0 ? [...frames.slice(index), ...frames.slice(0, index)] : frames) {
      if (
        !type ||
        visibleFields(type, track.attributes || {}, n).some(({ field, answer }) => field.required && !answer)
      )
        return { id, frame: n };
    }
  }
}
