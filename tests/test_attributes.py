"""Attribute definitions share the project. Answers stay with one track."""
import copy
import uuid

import pytest
from backend.app import db
from backend.app.annotation_export import annotation_document
from backend.app.attributes import ObjectType
from backend.app.native_annotations import preview_native_document
from backend.app.project_settings import ProjectSettings, update_settings
from backend.app.review_validation import validate_document
from backend.app.schema import Operation
from test_review_delivery import reviewed_project


def attribute(key, kind, scope='track', **extra):
    return dict(id=key, name=key, kind=kind, scope=scope, required=True, options=[]) | extra


def definition():
    return dict(id='person', name='Person', fields=[
        attribute('cap', 'boolean', 'range'),
        attribute('color', 'color', 'range', when=dict(field='cap', equals='yes'),
                  options=[dict(id='black', label='Black', color='#000000')]),
        attribute('age', 'range', options=[dict(id='young', label='0–17', min=0, max=17),
                                           dict(id='adult', label='18+', min=18)]),
        attribute('note', 'text', 'frame', required=False),
    ])


def point(frame, value):
    return dict(frame=frame, answer={'value': value} if value is not None else None)


def annotated(reviewed_project):
    pid, vid, ident, _ = reviewed_project
    project = update_settings(pid, ProjectSettings(name='Shop', base_revision=0, object_types=[definition()]))
    before = project['state']['identities'][ident]
    answers = dict(cap=dict(changes=[point(0, 'yes'), point(3, 'no')]),
                   color=dict(changes=[point(0, 'black'), point(3, None)]),
                   age=dict(answer=dict(status='unknown')),
                   note=dict(changes=[point(2, 'Clear view')]))
    record = dict(before, object_type_id='person', attributes=answers)
    db.apply(pid, Operation(id=str(uuid.uuid4()), label='Attributes', base_revision=1,
             changes=[dict(id=ident, collection='identities', before=before, after=record)]))
    return pid, vid, ident, annotation_document(pid, vid)


def test_required_only_on_present_frames_where_condition_applies(reviewed_project):
    pid, vid, ident, doc = annotated(reviewed_project)
    assert validate_document(doc)['passed']
    track = doc['state']['identities'][ident]
    track['attributes']['color']['changes'][1]['frame'] = 2
    report = validate_document(doc)
    assert report['summary']['tracks_incomplete'] == 1
    failures = report['errors']
    assert len(failures) == 1 and failures[0]['frame_index'] == 2
    assert failures[0]['identity_uuid'] == ident and failures[0]['code'] == 'missing_attribute'
    track['attributes']['color']['changes'][1]['answer'] = {'status': 'na'}
    assert validate_document(doc)['passed']
    doc['state']['object_types']['person']['fields'][-1]['required'] = True
    assert validate_document(doc)['errors'][0]['frame_index'] == 0


def test_round_trip_preserves_ids_rules_timing_and_undo(reviewed_project):
    pid, vid, ident, doc = annotated(reviewed_project)
    assert all('attributes' not in row for row in doc['annotation_index'])
    with db.transaction() as c:
        c.execute("DELETE FROM entities WHERE project_id=?", (pid,))
    project = db.snapshot(pid)
    result = preview_native_document(doc, project, vid)
    op = Operation(id='import', base_revision=2, label='Import', changes=result['changes'])
    db.apply(pid, op)
    again = annotation_document(pid, vid)
    assert validate_document(again)['passed']
    assert again['state']['object_types'] == doc['state']['object_types']
    saved = next(iter(again['state']['identities'].values()))
    assert saved['id'] != ident
    assert saved['attributes'] == doc['state']['identities'][ident]['attributes']
    assert saved['object_type_id'] == 'person'
    assert not any(c['collection'] == 'object_types' for c in preview_native_document(doc, db.snapshot(pid), vid)['changes'])
    db.apply(pid, Operation(id='undo', base_revision=3, compensates='import', label='Undo',
             changes=[dict(c, before=c['after'], after=None) for c in result['changes']]))
    assert db.snapshot(pid)['state'] == project['state']


def test_protect_answered_fields_and_rename_by_id(reviewed_project):
    pid, vid, ident, doc = annotated(reviewed_project)
    changed = definition()
    changed['fields'][0]['name'] = 'Has a cap'
    changed['fields'][1]['options'][0]['label'] = 'Jet black'
    saved = update_settings(pid, ProjectSettings(name='Shop', base_revision=2, object_types=[changed]))
    assert saved['state']['identities'][ident] == doc['state']['identities'][ident]
    with pytest.raises(ValueError, match='differ'):
        preview_native_document(doc, saved, vid)
    for types in ([], [dict(changed, fields=changed['fields'][:-1])]):
        with pytest.raises(ValueError):
            update_settings(pid, ProjectSettings(name='Shop', base_revision=3, object_types=types))
        assert db.snapshot(pid) == saved


@pytest.mark.parametrize('bad', ['overlap', 'cycle', 'wrong_condition', 'duplicate'])
def test_invalid_definitions(bad):
    item = definition()
    fields = item['fields']
    if bad == 'overlap':
        fields[2]['options'][1]['min'] = 17
    if bad == 'cycle':
        fields[0]['when'] = dict(field='color', equals='black')
    if bad == 'wrong_condition':
        fields[1]['when']['equals'] = 'never'
    if bad == 'duplicate':
        fields.append(copy.deepcopy(fields[0]))
    with pytest.raises(ValueError):
        ObjectType.model_validate(item)


@pytest.mark.parametrize('bad', [[point(6, 'no')], [point(2, 'yes'), point(2, 'no')],
                                  [point(1, 'maybe')], [point(5, 'yes'), point(1, 'no')]])
def test_reject_bad_attribute_import_without_writing(reviewed_project, bad):
    pid, vid, ident, doc = annotated(reviewed_project)
    before = db.snapshot(pid)
    doc['state']['identities'][ident]['attributes']['cap']['changes'] = bad
    with pytest.raises(ValueError):
        preview_native_document(doc, before, vid)
    assert not validate_document(doc)['passed']
    assert db.snapshot(pid) == before
