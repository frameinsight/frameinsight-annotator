"""Project label definitions and compact per-track answers. No box duplication."""
from bisect import bisect_right
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator

Key = Annotated[str, Field(pattern=r'^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$')]
Name = Annotated[str, Field(min_length=1, max_length=80, pattern=r'^\S(?:[^\r\n]*\S)?$')]


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True, allow_inf_nan=False)


class Option(Strict):
    id: Key
    label: Name
    color: str | None = Field(default=None, pattern='^#[a-fA-F0-9]{6}$')
    min: int | None = None
    max: int | None = None


class Condition(Strict):
    field: Key
    equals: Key


class Attribute(Strict):
    id: Key
    name: Name
    kind: Literal['single', 'multi', 'boolean', 'range', 'color', 'number', 'text']
    scope: Literal['track', 'range', 'frame']
    required: bool
    options: list[Option] = Field(max_length=100)
    when: Condition | None = None


def unique(items, label):
    names = [item.casefold() for item in items]
    if len(names) != len(set(names)):
        raise ValueError(f'Each {label} must be unique')


class ObjectType(Strict):
    id: Key
    name: Name
    fields: list[Attribute] = Field(max_length=100)

    @model_validator(mode='after')
    def check_fields(self):
        unique((f.name for f in self.fields), 'attribute name')
        previous = {}
        for f in self.fields:
            if f.id in previous:
                raise ValueError('Duplicate attribute ID')
            if bool(f.options) != (f.kind in ('single', 'multi', 'range', 'color')):
                raise ValueError(f'{f.name} needs options only for choice, range or color fields')
            unique((o.label for o in f.options), 'option name')
            unique((o.id for o in f.options), 'option ID')
            if f.kind == 'color' and any(not o.color for o in f.options):
                raise ValueError('Choose a color for every color option')
            if f.kind == 'range':
                if any(o.min is None or (o.max is not None and o.max < o.min) for o in f.options):
                    raise ValueError('Each range needs a minimum and a valid optional maximum')
                ordered = sorted(f.options, key=lambda o: o.min)
                if any(a.max is None or a.max >= b.min for a, b in zip(ordered, ordered[1:])):
                    raise ValueError(f'{f.name} ranges overlap. End each range before the next begins.')
            if f.when:
                parent = previous.get(f.when.field)
                order = ['track', 'range', 'frame']
                if not parent or order.index(parent.scope) > order.index(f.scope) or parent.kind not in ('boolean', 'single', 'color', 'range'):
                    raise ValueError(f'Choose an earlier compatible condition for {f.name}')
                choices = ['yes', 'no'] if parent.kind == 'boolean' else [o.id for o in parent.options]
                if f.when.equals not in choices:
                    raise ValueError(f'Choose a valid condition value for {f.name}')
            previous[f.id] = f
        return self


def catalog(types):
    if len(types) > 100:
        raise ValueError('A project supports up to 100 object types')
    unique((t.name for t in types), 'object type name')
    unique((t.id for t in types), 'object type ID')
    return {t.id: t.model_dump(exclude_none=True) for t in types}


class Value(Strict):
    value: str | int | float | list[Key]


class Status(Strict):
    status: Literal['unknown', 'na']


class Constant(Strict):
    answer: Value | Status


class Point(Strict):
    frame: int = Field(ge=0)
    answer: Value | Status | None


class Timeline(Strict):
    changes: list[Point] = Field(min_length=1)


Answers = dict[Key, Constant | Timeline]


def validate_answer(field, answer):
    if not answer or 'status' in answer:
        return
    value, kind = answer['value'], field['kind']
    allowed = {o['id'] for o in field['options']}
    if kind == 'multi':
        valid = isinstance(value, list) and bool(value) and len(set(value)) == len(value) and set(value) <= allowed
    elif kind == 'number':
        valid = type(value) in (float, int) and abs(value) <= 2**53 - 1
    elif kind == 'text':
        valid = isinstance(value, str) and bool(value.strip()) and len(value) <= 2000
    else:
        valid = isinstance(value, str) and value in ({'yes', 'no'} if kind == 'boolean' else allowed)
    if not valid:
        raise ValueError(f'Invalid answer for {field["name"]}. Keep options that are already in use.')


def validate_attributes(state, scopes, videos):
    types = state.get('object_types', {})
    if len(types) > 100:
        raise ValueError('Too many object types')
    unique((t['name'] for t in types.values()), 'object type name')
    for key, track in state['identities'].items():
        answers = track.get('attributes', {})
        type_id = track.get('object_type_id')
        if not type_id and not answers:
            continue
        if type_id not in types:
            raise ValueError('An assigned object type is missing. Reassign its tracks before removing it.')
        fields = {f['id']: f for f in types[type_id]['fields']}
        for fid, entry in answers.items():
            field = fields.get(fid)
            if not field or (field['scope'] == 'track') != ('answer' in entry):
                raise ValueError('Cannot remove or change the scope of an attribute with saved answers')
            if 'answer' in entry:
                validate_answer(field, entry['answer'])
                continue
            if len(scopes[key]) != 1:
                raise ValueError('Timed attributes need a track belonging to one video')
            count = videos[next(iter(scopes[key]))]['frame_count']
            last = -1
            for point in entry['changes']:
                if not last < point['frame'] < count:
                    raise ValueError('Attribute changes need unique, ordered frames inside the video')
                last = point['frame']
                validate_answer(field, point['answer'])


def missing_attributes(state, annotated):
    """Report the first affected annotated frame per missing field, never gaps."""
    types = state.get('object_types')
    if not types:
        return
    for (vid, ident), frames in annotated.items():
        track = state['identities'][ident]
        obj = types.get(track.get('object_type_id'))
        if not obj:
            yield vid, ident, min(frames), 'object type'
            continue
        missing = set()
        fields = obj['fields']
        if not any(field['required'] for field in fields):
            continue
        answers = track.get('attributes', {})
        for frame in sorted(frames):
            active = {}
            for field in fields:
                fid, when = field['id'], field.get('when')
                if when and active.get(when['field']) != when['equals']:
                    continue
                entry = answers.get(fid, {})
                answer = entry.get('answer')
                points = entry.get('changes')
                if points:
                    i = bisect_right(points, frame, key=lambda p: p['frame']) - 1
                    if i >= 0 and (field['scope'] == 'range' or points[i]['frame'] == frame):
                        answer = points[i]['answer']
                if answer:
                    active[fid] = answer.get('value')
                elif field['required'] and fid not in missing:
                    missing.add(fid)
                    yield vid, ident, frame, field['name']
