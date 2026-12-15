"""Large imports preserve the whole file and remain one atomic, undoable edit."""
import io
import json
import uuid
import zipfile
from collections import Counter

import pytest

from backend.app import db
from backend.app.annotation_import import preview
from test_delete_video import client, add_video


def operation(changes, revision=0, compensates=None):
    return {'id': str(uuid.uuid4()), 'base_revision': revision, 'label': 'Import annotations',
            'video_id': 'unused', 'frame_index': 0, 'compensates': compensates, 'changes': changes}


def native_document(video, count=50001):
    state = {key: {} for key in ('identities', 'segments', 'observations', 'intervals', 'links', 'reviews', 'proposal_reviews')}
    for track in range(1, 101):
        who, seg = f'track-{track}', f'segment-{track}'
        state['identities'][who] = {'id': who, 'person_id': track, 'box_styles': {
            'class:A': {'class_name': 'A', 'color': '#38bdf8'}, 'class:B': {'class_name': 'B', 'color': '#a3e635'}}}
        state['segments'][seg] = {'id': seg, 'video_id': 'source', 'identity_uuid': who, 'start': 0, 'end': video['frame_count']-1}
    for index in range(count):
        track, frame = index % 100 + 1, index // 100
        key = 'class:A' if track % 2 else 'class:B'
        state['observations'][str(index)] = {'id': str(index), 'video_id': 'source', 'identity_uuid': f'track-{track}',
            'segment_id': f'segment-{track}', 'frame_index': frame, 'boxes': {key: [10, 10, 30, 40]}, 'full_quality': 'unknown'}
    return {'format': 'frameinsight.annotations', 'schema_version': 3, 'videos': {'source': {**video, 'id': 'source'}}, 'state': state}


@pytest.fixture
def large_project(client):
    p = client.post('/api/projects', json={'name': 'Large import', 'classes': ['A', 'B']}).json()
    video = add_video(p['id'])
    db.update_video(video['id'], frame_count=501)
    return db.snapshot(p['id']), video['id']


def external_labels(kind, count=50001):
    if kind == 'mot':
        return '\n'.join(f'{n//100+1},{n%100+1},10,10,20,30,1,{1 if (n%100+1)%2 else 2},1' for n in range(count)).encode(), 'gt.txt'
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for frame in range((count+99)//100):
            rows = [f'{0 if track%2 else 1} .5 .5 .2 .4' + (f' {track}' if kind == 'yolo_tracks' else '')
                    for track in range(1, min(100, count-frame*100)+1)]
            archive.writestr(f'{frame}.txt', '\n'.join(rows))
    return output.getvalue(), 'labels.zip'


@pytest.mark.parametrize('kind', ['frameinsight', 'yolo', 'yolo_tracks', 'mot'])
def test_preview_above_50000_preserves_every_frame_class_and_track(large_project, kind):
    project, vid = large_project
    if kind == 'frameinsight': raw, name = json.dumps(native_document(project['videos'][vid])).encode(), 'labels.json'
    else: raw, name = external_labels(kind)
    result = preview(raw, name, project, vid, kind, frame_base=1 if kind == 'mot' else 0, class_names=['A', 'B'])
    assert result['summary']['boxes'] == 50001
    assert result['summary']['frames'] == 501
    assert (result['summary']['first_frame'], result['summary']['last_frame']) == (0, 500)
    observations = [c['after'] for c in result['changes'] if c['collection'] == 'observations']
    assert len(observations) == 50001
    assert Counter(o['frame_index'] for o in observations) == Counter({**dict.fromkeys(range(500), 100), 500: 1})
    assert Counter(next(iter(o['boxes'])) for o in observations) == {'class:A': 25001, 'class:B': 25000}
    tracks = {c['id']: c['after']['person_id'] for c in result['changes'] if c['collection'] == 'identities'}
    assert len(tracks) == (50001 if kind == 'yolo' else 100)
    if kind != 'yolo':
        assert {m['track_id'] for m in result['mapping']} == set(range(1, 101))
        assert all(next(iter(o['boxes'])) == ('class:A' if tracks[o['identity_uuid']] % 2 else 'class:B') for o in observations)
    assert db.snapshot(project['id']) == project


def test_large_operation_is_atomic_idempotent_and_compensates_exactly(large_project, client):
    project, vid = large_project
    raw = json.dumps(native_document(project['videos'][vid])).encode()
    result = preview(raw, 'labels.json', project, vid, 'frameinsight')
    body = {**operation(result['changes']), 'video_id': vid}
    route = f'/api/projects/{project["id"]}/operations/annotation-import'
    # Ordinary edits retain their protection; only this import path is expanded.
    assert client.post(f'/api/projects/{project["id"]}/operations', json=body).status_code == 422
    applied = client.post(route, json=body)
    assert applied.status_code == 200, applied.text[:300]
    imported = db.snapshot(project['id'])
    assert len(imported['state']['observations']) == 50001
    assert client.post(route, json=body).json()['duplicate'] is True
    assert db.snapshot(project['id']) == imported
    stale = client.post(route, json={**body, 'id': str(uuid.uuid4())})
    assert stale.status_code == 409
    inverse = [{**c, 'before': c['after'], 'after': c['before']} for c in body['changes']]
    undo = {**operation(inverse, 1, body['id']), 'video_id': vid}
    assert client.post(route, json=undo).status_code == 200
    assert db.snapshot(project['id'])['state'] == project['state']
    redo = {**operation(body['changes'], 2, undo['id']), 'video_id': vid}
    assert client.post(route, json=redo).status_code == 200
    assert db.snapshot(project['id'])['state'] == imported['state']


def test_large_zip_can_contain_more_than_30000_frame_labels(large_project):
    project, vid = large_project
    project['videos'][vid]['frame_count'] = 30001
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for n in range(30001): archive.writestr(f'{n}.txt', '0 .5 .5 .2 .4 7')
    result = preview(output.getvalue(), 'labels.zip', project, vid, 'yolo_tracks')
    assert result['summary']['boxes'] == result['summary']['frames'] == 30001
    assert result['summary']['tracks'] == 1


def test_large_import_stream_budget_rejects_before_mutation(large_project, client, monkeypatch):
    from backend.app import large_annotation_import as large
    project, vid = large_project
    monkeypatch.setattr(large, 'IMPORT_OPERATION_LIMIT', 1024)
    route = f'/api/projects/{project["id"]}/operations/annotation-import'
    raw = b' ' * 1025
    assert client.post(route, content=raw).status_code == 413
    # No Content-Length: enforce the actual streamed bytes as well.
    assert client.post(route, content=iter([raw[:500], raw[500:]])).status_code == 413
    assert db.snapshot(project['id']) == project


def test_invalid_large_import_rolls_back_and_rejects_bad_json(large_project, client):
    project, vid = large_project
    changes = [
        {'collection': 'identities', 'id': 'p', 'before': None, 'after': {'id': 'p', 'person_id': 8}},
        {'collection': 'segments', 'id': 's', 'before': None, 'after': {'id': 's', 'video_id': vid, 'identity_uuid': 'missing', 'start': 0, 'end': 0}}]
    route = f'/api/projects/{project["id"]}/operations/annotation-import'
    assert client.post(route, json={**operation(changes), 'video_id': vid}).status_code == 422
    assert client.post(route, content=b'{"id":').status_code == 422
    assert db.snapshot(project['id']) == project


def test_replacement_can_remove_and_insert_more_than_50000_entities(large_project, client):
    project, vid = large_project
    raw = json.dumps(native_document(project['videos'][vid], 25001)).encode()
    first = preview(raw, 'labels.json', project, vid, 'frameinsight')
    body = {**operation(first['changes']), 'video_id': vid}
    assert client.post(f'/api/projects/{project["id"]}/operations', json=body).status_code == 200
    before = db.snapshot(project['id'])
    replacement = preview(raw, 'labels.json', before, vid, 'frameinsight', mode='replace')
    assert len(replacement['changes']) > 50000
    route = f'/api/projects/{project["id"]}/operations/annotation-import'
    replace = {**operation(replacement['changes'], 1), 'video_id': vid}
    response = client.post(route, json=replace)
    assert response.status_code == 200, response.text[:300]
    after = db.snapshot(project['id'])
    assert len(after['state']['observations']) == 25001
    assert not set(after['state']['identities']) & set(before['state']['identities'])
    undo = {**operation([{**c, 'before': c['after'], 'after': c['before']} for c in replace['changes']], 2, replace['id']), 'video_id': vid}
    assert client.post(route, json=undo).status_code == 200
    assert db.snapshot(project['id'])['state'] == before['state']


def test_original_large_import_reserves_server_side_space_for_compensation(large_project, client, monkeypatch):
    from backend.app import large_annotation_import as large
    project, vid = large_project
    monkeypatch.setattr(large, 'IMPORT_OPERATION_LIMIT', 8192)
    raw = json.dumps({**operation([]), 'video_id': vid}).encode()
    raw += b' ' * (8191-len(raw))
    response = client.post(f'/api/projects/{project["id"]}/operations/annotation-import', content=raw)
    assert response.status_code == 413
    assert db.snapshot(project['id']) == project
