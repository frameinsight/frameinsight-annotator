import { answerAt } from './attributes';
import type { Answer, TrackAttributes } from './attribute-types';
import { unusedBoxColor, trackColor } from './colors';
import { convertLegacyExtended, mergeGeometry } from './identity';
import { isGeometryGenerated, markCorrected } from './interpolation';
import type { CameraSession } from './multicam';
import { boxKeys, identityVideoScopes, uuid, type Domain, type Identity, type Observation } from './types';

type Action = { split: number } | { merge: string; sessions: CameraSession[] };
const collections = ['identities', 'observations', 'segments', 'intervals', 'links'] as const;
const annotated = (o: Observation) => boxKeys(o).length > 0;

function splitAnswers(d: Domain, left: Identity, right: Identity, cut: number) {
  for (const field of d.object_types[left.object_type_id || '']?.fields || []) {
    const entry = left.attributes?.[field.id];
    if (!entry || !('changes' in entry)) continue;
    const after = entry.changes.filter((p) => p.frame >= cut);
    const carry = answerAt(field, left.attributes!, cut);
    if (field.scope === 'range' && carry && after[0]?.frame !== cut) after.unshift({ frame: cut, answer: carry });
    entry.changes = entry.changes.filter((p) => p.frame < cut);
    if (!entry.changes.length) delete left.attributes![field.id];
    if (after.length) right.attributes![field.id] = { changes: after };
    else delete right.attributes![field.id];
  }
}

function split(d: Domain, id: string, cut: number, number: number, color: string) {
  const rows = Object.values(d.observations);
  const before = rows.filter((o) => annotated(o) && o.frame_index < cut);
  const after = rows.filter((o) => annotated(o) && o.frame_index >= cut);
  if (!Number.isInteger(cut) || !before.length || !after.length)
    throw new Error('Choose a frame with boxes before it and at least one box on or after it.');
  const rightId = uuid(),
    left = d.identities[id];
  const right = (d.identities[rightId] = {
    ...structuredClone(left),
    id: rightId,
    person_id: number,
    name: 'Track ' + number,
    color,
  });
  splitAnswers(d, left, right, cut);
  const segmentIds = new Map<string, string>();
  for (const collection of ['segments', 'intervals'] as const) {
    for (const row of Object.values(d[collection])) {
      if (row.start >= cut) row.identity_uuid = rightId;
      else if ((row.end ?? Infinity) >= cut) {
        const key = uuid();
        const later = { ...row, id: key, identity_uuid: rightId, start: cut };
        if ('status' in later) {
          d.segments[key] = later;
          segmentIds.set(row.id, key);
        } else d.intervals[key] = { ...later, repair_id: later.repair_id || row.id };
        row.end = cut - 1;
      }
    }
  }
  for (const o of rows)
    if (o.frame_index >= cut) {
      o.identity_uuid = rightId;
      o.segment_id = segmentIds.get(o.segment_id) ?? o.segment_id;
      o.review_state = 'draft';
    }
  // A cut through an interpolated span needs an independent anchor on each side.
  for (const side of [before, after]) {
    const edges = new Map<string, Observation>();
    for (const o of side)
      for (const g of boxKeys(o)) {
        const edge = edges.get(g);
        if (!edge || (side === before ? o.frame_index > edge.frame_index : o.frame_index < edge.frame_index))
          edges.set(g, o);
      }
    for (const [g, o] of edges)
      if (isGeometryGenerated(o, g)) {
        markCorrected(o, g);
        o.review_state = 'draft';
      }
  }
  return { selected: rightId, number, remaining: before.length, moved: after.length };
}

function sameAnswer(a: Answer | null, b: Answer | null) {
  const key = (answer: Answer | null) =>
    answer && 'value' in answer && Array.isArray(answer.value) ? [...answer.value].sort() : answer;
  return JSON.stringify(key(a)) === JSON.stringify(key(b));
}

function mergeAnswers(d: Domain, keep: Identity, source: Identity) {
  if (keep.object_type_id && source.object_type_id && keep.object_type_id !== source.object_type_id)
    throw new Error('These tracks have different object types. Choose matching types first.');
  const type = keep.object_type_id || source.object_type_id;
  if (!type) return;
  const a = keep.attributes || {},
    b = source.attributes || {},
    merged: TrackAttributes = {};
  const rows = Object.values(d.observations).filter(annotated);
  const frames = (id: string) => new Set(rows.filter((o) => o.identity_uuid === id).map((o) => o.frame_index));
  const keepFrames = frames(keep.id),
    sourceFrames = frames(source.id);
  for (const field of d.object_types[type].fields) {
    const left = a[field.id],
      right = b[field.id];
    if (!left && !right) continue;
    if (field.scope === 'track') {
      if (left && right && 'answer' in left && 'answer' in right && !sameAnswer(left.answer, right.answer))
        throw new Error('Different answers for “' + field.name + '”. Make the answers match before merging.');
      merged[field.id] = left || right;
      continue;
    }
    const points = (entry: typeof left) =>
      new Set(entry && 'changes' in entry ? entry.changes.map((p) => p.frame) : []);
    const aPoints = points(left),
      bPoints = points(right);
    // Sample range inheritance only where a track has evidence. A later track
    // with no answer must not silently inherit the earlier track's answer.
    const range = field.scope === 'range';
    const events = new Set([...aPoints, ...bPoints, ...(range ? keepFrames : []), ...(range ? sourceFrames : [])]);
    const changes: { frame: number; answer: Answer | null }[] = [];
    let previous: Answer | null = null;
    for (const frame of [...events].sort((x, y) => x - y)) {
      const x = aPoints.has(frame) || (range && keepFrames.has(frame)) ? answerAt(field, a, frame) : null;
      const y = bPoints.has(frame) || (range && sourceFrames.has(frame)) ? answerAt(field, b, frame) : null;
      if (((x && y) || (aPoints.has(frame) && bPoints.has(frame))) && !sameAnswer(x, y))
        throw new Error(
          'Different answers for “' + field.name + '” on frame ' + frame + '. Resolve them before merging.',
        );
      const answer = x ?? y;
      if (aPoints.has(frame) || bPoints.has(frame) || !sameAnswer(answer, previous))
        changes.push({ frame, answer });
      previous = answer;
    }
    if (changes.length) merged[field.id] = { changes };
  }
  keep.object_type_id = type;
  keep.attributes = merged;
}

// An explicit box in either input takes precedence over a deletion marker
// from the other. Retain all remaining hidden frames and their repair IDs.
function trimGaps(d: Domain) {
  const frames = new Map<string, number[]>();
  for (const row of Object.values(d.observations))
    for (const g of boxKeys(row)) {
      if (!frames.has(g)) frames.set(g, []);
      frames.get(g)!.push(row.frame_index);
    }
  for (const list of frames.values()) list.sort((a, b) => a - b);
  for (const gap of Object.values(d.intervals)) {
    const list = frames.get(gap.geometry || '');
    if (!list) continue;
    let start = gap.start;
    const end = gap.end ?? Infinity;
    for (const frame of list) {
      if (frame < start) continue;
      if (frame > end) break;
      if (frame > start) {
        const id = uuid();
        d.intervals[id] = { ...gap, id, start, end: frame - 1, repair_id: gap.repair_id || gap.id };
      }
      start = frame + 1;
    }
    if (start > end) delete d.intervals[gap.id];
    else gap.start = start;
  }
}

function merge(d: Domain, video: string, id: string, other: string, sessions: CameraSession[]) {
  const keep = d.identities[id],
    source = d.identities[other];
  if (id === other || !source) throw new Error('Choose another track from this video.');
  const rows = Object.values(d.observations).filter(annotated);
  const moved = rows.filter((o) => o.identity_uuid === other).length;
  if (!moved || moved === rows.length) throw new Error('Both tracks need at least one box.');
  for (const session of sessions) {
    const shared = (key: string) =>
      session.assignments.find((a) => a.video_id === video && a.identity_uuid === key)?.person_uuid;
    if (shared(other) && shared(other) !== shared(id))
      throw new Error(
        'Check the shared person in “' +
          session.name +
          '”. Keep the linked track or resolve its assignment before merging.',
      );
  }
  mergeAnswers(d, keep, source);
  convertLegacyExtended(d, id);
  convertLegacyExtended(d, other);
  mergeGeometry(d, other, id);
  trimGaps(d);
  return {
    selected: id,
    number: keep.person_id,
    remaining: Object.values(d.observations).filter(annotated).length,
    moved,
  };
}

// Prepare the exact edit on just the affected tracks. Cancel and failed
// previews never touch live state. Confirmation uses one normal undo entry.
export function planTrackEdit(state: Domain, video: string, id: string, action: Action, colors: string[] = []) {
  const ids = new Set([id, ...('merge' in action ? [action.merge] : [])]);
  const scopes = identityVideoScopes(state);
  for (const key of ids) {
    const videos = scopes.get(key);
    if (!state.identities[key] || !videos?.has(video) || videos.size !== 1)
      throw new Error('Choose tracks that belong only to this video.');
  }
  const scope: Domain = {
    identities: {},
    observations: {},
    segments: {},
    intervals: {},
    links: {},
    object_types: {},
    reviews: {},
    proposal_reviews: {},
  };
  for (const key of ids) {
    const p = state.identities[key];
    scope.identities[key] = p;
    if (p.object_type_id) scope.object_types[p.object_type_id] = state.object_types[p.object_type_id];
  }
  for (const collection of ['segments', 'observations', 'intervals'] as const)
    for (const row of Object.values(state[collection]))
      if (ids.has(row.identity_uuid)) (scope[collection] as Record<string, unknown>)[row.id] = row;
  if ('merge' in action)
    for (const link of Object.values(state.links))
      if (ids.has(link.source) || ids.has(link.target)) scope.links[link.id] = link;
  const draft = structuredClone(scope);
  const used = new Set(
    [...scopes].filter(([, v]) => !v.size || v.has(video)).map(([key]) => state.identities[key].person_id),
  );
  let number = 1;
  while (used.has(number)) number++;
  const result =
    'split' in action
      ? split(
          draft,
          id,
          action.split,
          number,
          unusedBoxColor([
            ...colors,
            ...Object.values(state.identities).map((p) => p.color || trackColor(p.person_id, p.id)),
          ]),
        )
      : merge(draft, video, id, action.merge, action.sessions);
  return {
    ...result,
    apply(target: Domain) {
      for (const collection of collections) {
        for (const key of Object.keys(scope[collection])) delete target[collection][key];
        Object.assign(target[collection], draft[collection]);
      }
    },
  };
}
