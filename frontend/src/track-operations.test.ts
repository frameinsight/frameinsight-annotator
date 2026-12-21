import { describe, expect, it } from 'vitest';
import type { AttributeField } from './attribute-types';
import { answerAt, writeAnswer } from './attributes';
import type { CameraSession } from './multicam';
import { annotationKeyframes, interpolatePerson } from './interpolation';
import { planTrackEdit } from './track-operations';
import { emptyObservation, setBox, validateDomain, type Domain, type Video } from './types';

const fields: AttributeField[] = (['track', 'range', 'frame'] as const).map((scope) => ({
  id: scope,
  name: scope,
  kind: 'text',
  required: false,
  options: [],
  scope,
}));
const [track, range, frame] = fields;
const videos = {
  a: { width: 640, height: 360, frame_count: 100 } as Video,
  b: { width: 640, height: 360, frame_count: 100 } as Video,
};
const yes = { value: 'yes' },
  no = { value: 'no' };
function setup() {
  const d: Domain = {
    identities: {},
    observations: {},
    segments: {},
    intervals: {},
    links: {},
    reviews: {},
    proposal_reviews: {},
    object_types: { person: { id: 'person', name: 'Person', fields } },
  };
  function add(id: string, n: number, frames: number[], g = 'class:Person', video = 'a') {
    d.identities[id] = {
      id,
      person_id: n,
      name: 'Track ' + n,
      color: '#818cf8',
      object_type_id: 'person',
      attributes: {},
      box_styles: { [g]: { class_name: g.slice(6), color: '#fbbf24' } },
    };
    d.segments[id] = { id, identity_uuid: id, start: frames[0], end: null, status: 'verified', video_id: video };
    for (const f of frames) {
      const o = emptyObservation(video, f, id, id);
      setBox(o, g, [f, 1, f + 10, 99]);
      o.provenance[g] = { origin: 'manual', proposal_id: null, human_corrected: false };
      d.observations[o.id] = o;
    }
    return d.identities[id].attributes!;
  }
  const attrs = add('one', 1, [0, 10]);
  add('elsewhere', 2, [0], 'class:Person', 'b');
  const merge = (source: string, sessions: CameraSession[] = []) =>
    planTrackEdit(d, 'a', 'one', { merge: source, sessions });
  return { d, add, attrs, merge };
}
describe('local track operations', () => {
  it('splits a generated span with two independent anchors, a free per-video number and a new color', () => {
    const { d } = setup();
    interpolatePerson(d, 'a', 'one', [], undefined, 'class:Person');
    const original = structuredClone(d);
    const plan = planTrackEdit(d, 'a', 'one', { split: 4 });
    expect(d).toEqual(original);
    expect(plan).toMatchObject({ number: 2, remaining: 4, moved: 7 });
    plan.apply(d);
    expect(d.identities[plan.selected].color).not.toEqual(d.identities.one.color);
    expect(annotationKeyframes(d, 'a', 'one', 'class:Person')).toEqual([0, 3]);
    expect(annotationKeyframes(d, 'a', plan.selected, 'class:Person')).toEqual([4, 10]);
    expect(d.segments.one.end).toBe(3);
    expect(d.segments.elsewhere).toEqual(original.segments.elsewhere);
    validateDomain(d, videos);
  });
  it('preserves gaps, inherited changes and exact frame answers when cut inside a gap and joined again', () => {
    const { d, attrs, merge } = setup();
    writeAnswer(attrs, track, 0, yes);
    writeAnswer(attrs, range, 0, yes);
    writeAnswer(attrs, range, 8, null);
    writeAnswer(attrs, frame, 2, no);
    writeAnswer(attrs, frame, 7, yes);
    d.intervals.g = {
      id: 'g',
      video_id: 'a',
      geometry: 'class:Person',
      identity_uuid: 'one',
      start: 1,
      end: 9,
      reason: 'occlusion',
      evidence_note: 'wall',
    };
    const plan = planTrackEdit(d, 'a', 'one', { split: 6 });
    plan.apply(d);
    const left = d.identities.one.attributes!,
      right = d.identities[plan.selected].attributes!;
    expect(answerAt(track, right, 6)).toEqual(yes);
    expect(answerAt(range, right, 5)).toBeNull();
    expect(answerAt(range, right, 6)).toEqual(yes);
    expect(answerAt(range, right, 8)).toBeNull();
    expect(answerAt(frame, right, 2)).toBeNull();
    expect(answerAt(frame, right, 7)).toEqual(yes);
    expect(answerAt(frame, left, 7)).toBeNull();
    expect(d.intervals.g.end).toBe(5);
    expect(Object.values(d.intervals)).toContainEqual(
      expect.objectContaining({ identity_uuid: plan.selected, start: 6, end: 9 }),
    );
    validateDomain(d, videos);
    merge(plan.selected).apply(d);
    expect(answerAt(range, d.identities.one.attributes!, 7)).toEqual(yes);
    expect(answerAt(range, d.identities.one.attributes!, 8)).toBeNull();
    expect(interpolatePerson(d, 'a', 'one', [], undefined, 'class:Person')).toBe(0);
    validateDomain(d, videos);
  });
  it('combines complementary classes and preserves evidence from the removed ID', () => {
    const { d, add, merge } = setup();
    add('head', 3, [0, 4], 'class:Head');
    d.links.l = { id: 'l', source: 'head', target: 'elsewhere', relation: 'same', evidence_note: 'verified' };
    merge('head').apply(d);
    expect(d.links.l.source).toBe('one');
    expect(
      Object.values(d.observations).find((o) => o.identity_uuid === 'one' && o.frame_index === 0)?.boxes,
    ).toEqual({ 'class:Person': [0, 1, 10, 99], 'class:Head': [0, 1, 10, 99] });
    expect(d.identities.head).toBeUndefined();
    expect(d.identities.one.box_styles?.['class:Head']).toBeDefined();
    validateDomain(d, videos);
  });
  it('clips hidden spans only at existing boxes and leaves unanswered ranges empty', () => {
    const { d, add, attrs, merge } = setup();
    add('other', 2, [4, 5]);
    writeAnswer(attrs, range, 0, yes);
    d.intervals.g = {
      id: 'g',
      video_id: 'a',
      identity_uuid: 'one',
      start: 1,
      end: 9,
      geometry: 'class:Person',
      reason: 'unknown',
      evidence_note: '',
    };
    merge('other').apply(d);
    expect(
      Object.values(d.intervals)
        .map((g) => [g.start, g.end])
        .sort(),
    ).toEqual([
      [1, 3],
      [6, 9],
    ]);
    expect(answerAt(range, d.identities.one.attributes!, 4)).toBeNull();
    expect(answerAt(range, d.identities.one.attributes!, 10)).toEqual(yes);
    validateDomain(d, videos);
  });
  it.each(fields)('rejects conflicting $scope answers without mutation', (field) => {
    const { d, add, attrs, merge } = setup();
    const other = add('other', 2, [0], 'class:Cap');
    writeAnswer(attrs, field, 0, no);
    writeAnswer(other, field, 0, yes);
    const before = structuredClone(d);
    expect(() => merge('other')).toThrow('Different answers');
    expect(d).toEqual(before);
  });
  it('rejects incompatible types and an explicit different-object decision', () => {
    const { d, add, merge } = setup();
    add('other', 2, [3]);
    d.object_types.car = { id: 'car', name: 'Car', fields: [] };
    d.identities.other.object_type_id = 'car';
    expect(() => merge('other')).toThrow('different object types');
    d.identities.other.object_type_id = 'person';
    d.links.link = {
      id: 'link',
      source: 'one',
      target: 'other',
      relation: 'different',
      evidence_note: 'Different objects',
    };
    expect(() => merge('other')).toThrow('marked different');
  });
  it('guards shared assignments and identities that span multiple videos', () => {
    const { d, add, merge } = setup();
    add('other', 2, [3]);
    const assignment = { video_id: 'a', identity_uuid: 'other', person_uuid: 'shared' };
    const session = { name: 'Kitchen', assignments: [assignment] } as CameraSession;
    expect(() => merge('other', [session])).toThrow('Kitchen');
    session.assignments.push({ ...assignment, identity_uuid: 'one', person_uuid: 'different' });
    expect(() => merge('other', [session])).toThrow('Kitchen');
    session.assignments[1].person_uuid = 'shared';
    expect(() => merge('other', [session])).not.toThrow();
    expect(() => merge('elsewhere')).toThrow('only to this video');
    d.segments.more = { ...d.segments.one, id: 'more', video_id: 'b' };
    expect(() => planTrackEdit(d, 'a', 'one', { split: 3 })).toThrow('only to this video');
    expect(() => merge('other')).toThrow('only to this video');
  });
});
