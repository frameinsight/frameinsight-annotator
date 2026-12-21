import { describe, expect, it } from 'vitest';
import type { AttributeField, TrackAttributes } from './attribute-types';
import { answerAt, nextIncomplete, visibleFields, writeAnswer } from './attributes';
import { emptyObservation, type Project } from './types';

const cap: AttributeField = {
  id: 'cap',
  name: 'Cap',
  kind: 'boolean',
  scope: 'range',
  options: [],
  required: true,
};
const color: AttributeField = {
  id: 'color',
  name: 'Color',
  kind: 'color',
  scope: 'range',
  required: true,
  options: [{ id: 'black', label: 'Black', color: '#000000' }],
  when: { field: 'cap', equals: 'yes' },
};
const type = { id: 'person', name: 'Person', fields: [cap, color] };
const yes = { value: 'yes' },
  no = { value: 'no' };

describe('track answers', () => {
  it('uses exact frame boundaries, keeps future changes and distinguishes clearing from removal', () => {
    const values: TrackAttributes = {};
    writeAnswer(values, cap, 500, no);
    writeAnswer(values, cap, 10, yes);
    expect(answerAt(cap, values, 9)).toBeNull();
    expect(answerAt(cap, values, 499)).toEqual(yes);
    expect(answerAt(cap, values, 500)).toEqual(no);
    writeAnswer(values, cap, 100, null);
    expect(answerAt(cap, values, 499)).toBeNull();
    writeAnswer(values, cap, 100, null, true);
    expect(answerAt(cap, values, 499)).toEqual(yes);
    expect(answerAt(cap, values, 800)).toEqual(no);
  });

  it('shows a dependent field only while its parent matches', () => {
    const values: TrackAttributes = {};
    writeAnswer(values, cap, 0, yes);
    writeAnswer(values, color, 0, { value: 'black' });
    writeAnswer(values, cap, 2, no);
    writeAnswer(values, cap, 5, { status: 'unknown' });
    expect(visibleFields(type, values, 1)).toHaveLength(2);
    expect(visibleFields(type, values, 2)).toEqual([{ field: cap, answer: no }]);
    expect(visibleFields(type, values, 5)).toHaveLength(1);
    expect(visibleFields(type, values, 1)[1].answer).toEqual({ value: 'black' });
  });

  it('keeps track answers compact and never propagates a single-frame answer', () => {
    const values: TrackAttributes = {};
    const multi: AttributeField = { ...cap, scope: 'track', kind: 'multi' };
    const note: AttributeField = { ...color, scope: 'frame', kind: 'text' };
    writeAnswer(values, multi, 50, { value: ['bag', 'glasses'] });
    writeAnswer(values, note, 100, { value: 'Turning' });
    expect(answerAt(note, values, 101)).toBeNull();
    expect(answerAt(multi, values, 0)).toEqual({ value: ['bag', 'glasses'] });
    expect(answerAt(multi, values, 5000)).toEqual({ value: ['bag', 'glasses'] });
    writeAnswer(values, note, 100, null);
    expect(Object.keys(values)).toEqual(['cap']);
  });

  it('finds missing answers only on annotated frames and in the selected video', () => {
    const attributes: TrackAttributes = {};
    const project: Project = {
      id: 'p',
      revision: 0,
      name: 'Shop',
      videos: {},
      state: {
        object_types: { person: type },
        segments: {},
        links: {},
        reviews: {},
        intervals: {},
        proposal_reviews: {},
        identities: { one: { id: 'one', name: 'One', person_id: 1, object_type_id: 'person', attributes } },
        observations: {},
      },
    };
    for (const n of [10, 25]) {
      const row = emptyObservation('v', n, 'one', 's');
      row.person_visible = [1, 2, 3, 4];
      project.state.observations[row.id] = row;
    }
    writeAnswer(attributes, cap, 10, no);
    writeAnswer(attributes, cap, 13, yes);
    expect(nextIncomplete(project, 'v', 'one', 10)).toEqual({ id: 'one', frame: 25 });
    expect(nextIncomplete(project, 'other', '', 0)).toBeUndefined();
    writeAnswer(attributes, color, 25, { status: 'unknown' });
    expect(nextIncomplete(project, 'v', 'one', 10)).toBeUndefined();
  });
});
