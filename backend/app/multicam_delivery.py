"""Revision-bound, media-free multi-camera delivery and explicit remapped import.

Shared people belong to a camera session. Equal local track numbers never imply
an association. Imports add tracks by default; replacing mapped cameras requires
an explicit revision-bound preview confirmation.
"""
import copy
import hashlib
import json
import re
import uuid
from itertools import chain, zip_longest
from pathlib import Path

from fastapi import APIRouter, File, Form, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from . import db
from .annotation_export import annotation_document
from .config import DATA, safe_path
from .export_names import json_filename
from .multicam import get_session, insert_session, list_sessions, prune_assignments, validate_session_snapshot
from .native_annotations import preview_native_document, replacement_changes
from .geometry import box_items
from .session_json import SessionDocument, read_session_json
from .review_validation import LIMITATION, validate_document
from .schema import Operation, validate_state, identity_video_scopes
from .version import APP_VERSION
from .video import sha256

router = APIRouter()
FORMAT = 'frameinsight.multicam.annotations'
IMPORT_BATCH_SIZE = 49000


class SessionValidation(BaseModel):
    revision: int = Field(ge=0)
    project_revision: int = Field(ge=0)
    visual_confirmed: bool = False


class SessionExport(BaseModel):
    revision: int = Field(ge=0)
    project_revision: int = Field(ge=0)
    validation_id: str
    filename: str | None = None


def scope_document(document, video_ids):
    """Keep v3 semantics intact, including every class and hidden interval."""
    document = copy.deepcopy(document)
    ids = set(video_ids)
    state = document['state']
    people = {row['identity_uuid'] for col in ('segments', 'observations', 'intervals')
              for row in state[col].values() if row['video_id'] in ids}
    for col in ('segments', 'observations', 'intervals', 'reviews', 'proposal_reviews'):
        state[col] = {key: row for key, row in state[col].items() if row['video_id'] in ids}
    state['identities'] = {key: row for key, row in state['identities'].items() if key in people}
    state['links'] = {key: row for key, row in state['links'].items() if row['source'] in people and row['target'] in people}
    for key in ('videos', 'frames'):
        document[key] = {vid: value for vid, value in document[key].items() if vid in ids}
    for key in ('annotation_index', 'frame_annotations', 'visibility_intervals', 'presence_intervals'):
        document[key] = [row for row in document[key] if row['video_id'] in ids]
    rows = document['annotation_index']
    document['video_scope'] = next(iter(ids)) if len(ids) == 1 else None
    document['summary'] = {
        'videos': len(ids), 'people': len(people), 'observations': len(state['observations']), 'boxes': len(rows),
        'boxes_by_class': {key: sum(row['class_key'] == key for row in rows) for key in sorted({r['class_key'] for r in rows})},
        'visible_boxes': sum(row['class_key'] == 'person_visible' for row in rows),
        'extended_boxes': sum(row['class_key'] == 'person_ext' for row in rows),
        'frames_in_ledger': sum(map(len, document['frames'].values())),
        'whole_frames_checked': sum(bool(row['complete']) for row in state['reviews'].values()),
    }
    document['conventions']['active_classes'] = sorted({row['class_name'] for row in rows}) or document['classes']
    return document


def session_document(session, project):
    """Caller holds the write transaction so all source snapshots are consistent."""
    annotations = scope_document(annotation_document(project['id']), [c['video_id'] for c in session['cameras']])
    people = {person['id']: person for person in session['people']}
    assignments = {(a['video_id'], a['identity_uuid']): a['person_uuid'] for a in session['assignments']}
    cameras = {camera['video_id']: camera for camera in session['cameras']}
    origins = {vid: ledger[0]['seconds'] if ledger else 0 for vid, ledger in annotations['frames'].items()}
    for key in ('annotation_index', 'frame_annotations'):
        for row in annotations[key]:
            person_uuid = assignments.get((row['video_id'], row['identity_uuid']))
            timestamp = row['timestamp_seconds']
            row.update(camera_id=cameras[row['video_id']]['id'], person_uuid=person_uuid,
                       shared_person_id=people[person_uuid]['person_id'] if person_uuid else None,
                       session_timestamp_seconds=(timestamp-origins[row['video_id']]+cameras[row['video_id']]['offset_seconds']) if timestamp is not None else None)
    return {'format': FORMAT, 'schema_version': 1, 'app_version': APP_VERSION, 'exported_at': db.now(),
            'media_included': False, 'history_included': False, 'session': copy.deepcopy(session), 'annotations': annotations,
            'conventions': {'shared_identity_scope': 'session: use (session.id, person_uuid) together; shared_person_id is its positive display number.',
                            'local_identity_scope': 'video: local person_id/track_id and identity_uuid are preserved. Equal local numbers across cameras do not imply the same person.',
                            'synchronization': 'session_timestamp_seconds = source timestamp_seconds - first source timestamp_seconds + camera.offset_seconds.',
                            'unassigned': 'Null person_uuid and shared_person_id mean no cross-camera association has been confirmed.',
                            'absence': 'A missing box is annotation absence, not evidence of physical occlusion. Cameras may observe the same person simultaneously.'}}


def _fingerprint(document):
    # Output timestamps and descriptive validation proofs do not change annotation content.
    return hashlib.sha256(json.dumps({'session': document['session'],
        'annotations': {key: document['annotations'][key] for key in ('project', 'classes', 'class_colors', 'videos', 'frames', 'state')}},
        sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def structural_report(document):
    annotation = document['annotations']
    # read_session_json has already parsed every byte and checked duplicate keys,
    # numeric validity and nesting. Re-serializing its disk-backed row arrays
    # would create the full large document in memory again.
    report = validate_document(annotation, check_serialization=not isinstance(document, SessionDocument))
    session = document['session']
    project = {**annotation['project'], 'videos': annotation['videos'], 'state': annotation['state']}
    before = len(report['errors'])
    try:
        validate_session_snapshot(session, project, minimum_cameras=2)
    except (ValueError, KeyError, TypeError) as error:
        report['errors'].append({'code': 'session_references', 'message': str(error)})
    report['checks'].append({'name': 'Camera, shared person and local track references', 'passed': len(report['errors']) == before})
    if len(report['errors']) == before:
        people = {person['id']: person for person in session['people']}
        assignments = {(a['video_id'], a['identity_uuid']): a['person_uuid'] for a in session['assignments']}
        cameras = {camera['video_id']: camera for camera in session['cameras']}
        visible = {}
        unassigned = set()
        before = len(report['errors'])
        for row in chain(annotation['annotation_index'], annotation['frame_annotations']):
            vid, identity = row['video_id'], row['identity_uuid']
            shared = assignments.get((vid, identity))
            ledger = annotation['frames'].get(vid, [])
            expected_time = (row['timestamp_seconds']-ledger[0]['seconds']+cameras[vid]['offset_seconds']) if ledger and row['timestamp_seconds'] is not None else None
            if (row.get('person_uuid') != shared or row.get('shared_person_id') != (people[shared]['person_id'] if shared else None)
                or row.get('camera_id') != cameras[vid]['id'] or row.get('session_timestamp_seconds') != expected_time):
                report['errors'].append({'code': 'shared_identity_index', 'message': 'Shared identity or synchronized timestamp differs from the camera session.', 'video_id': vid, 'frame_index': row['frame_index']})
        for row in annotation['annotation_index']:
            shared = assignments.get((row['video_id'], row['identity_uuid']))
            if shared:
                visible.setdefault((row['video_id'], shared, row['frame_index']), set()).add(row['identity_uuid'])
            else:
                unassigned.add((row['video_id'], row['identity_uuid']))
        for vid, identity in sorted(unassigned):
            report['warnings'].append({'code': 'unassigned_track', 'message': 'This local track has no shared person assignment.', 'video_id': vid, 'identity_uuid': identity})
        overlaps = {}
        for (vid, person, frame), local_ids in visible.items():
            if len(local_ids) > 1:
                overlaps.setdefault((vid, person), []).append(frame)
        for (vid, person), frames in overlaps.items():
            report['warnings'].append({'code': 'same_camera_overlap', 'message': 'Multiple tracks assigned to this person have boxes on the same frame in one camera. Review the assignment.',
                                      'video_id': vid, 'person_uuid': person, 'first_frame': min(frames), 'last_frame': max(frames), 'frames': len(frames)})
        report['checks'].append({'name': 'Shared identities and synchronized timestamps in exported rows', 'passed': len(report['errors']) == before})
    report['passed'] = not report['errors']
    report['summary'].update(cameras=len(session['cameras']), shared_people=len(session['people']), assignments=len(session['assignments']))
    report['limitation'] = LIMITATION + ' Cross-camera matches and camera synchronization require human review.'
    return report


def _current(c, sid, revision, project_revision):
    session = get_session(sid, connection=c)
    project = db.get_state(c, session['project_id'])
    if session['revision'] != revision:
        raise ValueError('The camera session changed. Reload and validate again.')
    if project['revision'] != project_revision:
        raise db.Conflict(project['revision'])
    return session, project


@router.post('/api/camera-sessions/{sid}/validate')
def validate_session(sid: str, body: SessionValidation):
    if not body.visual_confirmed:
        raise ValueError('Review the camera recordings and confirm the annotations and shared identities first.')
    with db.transaction() as c:
        session, project = _current(c, sid, body.revision, body.project_revision)
        document = session_document(session, project)
        report = structural_report(document)
        report.update(validation_id=str(uuid.uuid4()), session_id=sid, project_id=project['id'], revision=session['revision'],
                      project_revision=project['revision'], fingerprint=_fingerprint(document), app_version=APP_VERSION, created_at=db.now())
        c.execute('INSERT INTO validations VALUES(?,?,?,?,?,?)', (report['validation_id'], project['id'], sid, project['revision'], 'multicamera', json.dumps(report)))
        return report


def validation_proof(c, sid, settings):
    session, project = _current(c, sid, settings['revision'], settings['project_revision'])
    row = c.execute('SELECT data FROM validations WHERE id=? AND project_id=? AND video_id=? AND review_job_id=?',
                    (settings['validation_id'], project['id'], sid, 'multicamera')).fetchone()
    if not row:
        raise ValueError('Validate this camera session before exporting.')
    report = json.loads(row['data'])
    document = session_document(session, project)
    if (not report.get('passed') or report.get('app_version') != APP_VERSION or report.get('revision') != session['revision']
        or report.get('project_revision') != project['revision'] or report.get('fingerprint') != _fingerprint(document)):
        raise ValueError('The camera session or its annotations changed. Validate again before exporting.')
    return document, report


@router.post('/api/camera-sessions/{sid}/export')
def export_session(sid: str, body: SessionExport):
    path = None
    try:
        with db.transaction() as c:
            document, report = validation_proof(c, sid, body.model_dump())
            document['validation'] = report
            eid = str(uuid.uuid4())
            path = DATA / 'exports' / f'{eid}.json'
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open('w', encoding='utf-8') as output:
                json.dump(document, output, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
            name = json_filename(body.filename or document['session']['name'])
            data = {'id': eid, 'project_id': document['session']['project_id'], 'session_id': sid, 'path': str(path),
                    'filename': name, 'file_hash': sha256(path), 'settings': body.model_dump(), 'created_at': db.now(), 'format': FORMAT}
            c.execute('INSERT INTO exports VALUES(?,?,?)', (eid, data['project_id'], json.dumps(data)))
        return {'export_id': eid, 'filename': name, 'download_url': f'/api/camera-session-exports/{eid}/download'}
    except Exception:
        if path:
            path.unlink(missing_ok=True)
        raise


@router.get('/api/camera-session-exports/{eid}/download')
def download_session_export(eid: str, filename: str | None = None):
    with db.transaction() as c:
        row = c.execute('SELECT data FROM exports WHERE id=?', (eid,)).fetchone()
        if not row:
            raise KeyError('Export not found')
        data = json.loads(row['data'])
        if data.get('format') != FORMAT:
            raise ValueError('This is not a camera session export')
        validation_proof(c, data['session_id'], data['settings'])
        path = safe_path(data['path'], DATA)
        if not path.is_file() or sha256(path) != data['file_hash']:
            raise ValueError('The export file changed. Prepare the download again.')
    return FileResponse(path, filename=json_filename(filename or data['filename']), media_type='application/json', headers={'X-Content-Type-Options': 'nosniff'})


def _scope_import_state(source, video_id):
    """A camera's editable records, without copying all cameras and indexes."""
    state = source['state']
    people = {row['identity_uuid'] for col in ('segments', 'observations', 'intervals')
              for row in state[col].values() if row['video_id'] == video_id}
    selected = {col: {key: row for key, row in state[col].items() if row['video_id'] == video_id}
                for col in ('segments', 'observations', 'intervals', 'reviews', 'proposal_reviews')}
    selected['object_types'] = state.get('object_types', {})
    selected['identities'] = {key: row for key, row in state['identities'].items() if key in people}
    selected['links'] = {key: row for key, row in state['links'].items()
                         if row['source'] in people and row['target'] in people}
    return {'format': source['format'], 'schema_version': source['schema_version'],
            'videos': {video_id: source['videos'][video_id]}, 'state': selected}


def _mapped_import_impact(c, project, document, video_mapping):
    if not isinstance(video_mapping, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in video_mapping.items()):
        raise ValueError('Map every source video ID to an existing video in this project.')
    source = document['annotations']
    if set(source['videos']) != {camera['video_id'] for camera in document['session']['cameras']}:
        raise ValueError('The annotation videos must match the exported camera membership exactly.')
    if set(video_mapping) != set(source['videos']) or len(set(video_mapping.values())) != len(video_mapping):
        raise ValueError('Map each exported camera video to a different existing target video; no automatic filename or ID matching.')
    scopes = identity_video_scopes(project['state'])
    imported_scopes = identity_video_scopes(source['state'])
    def counts(state):
        values = {}
        for observation in state['observations'].values():
            vid = observation['video_id']
            values[vid] = values.get(vid, 0) + sum(1 for _ in box_items(observation))
        return values
    existing_boxes, imported_boxes = counts(project['state']), counts(source['state'])
    cameras = []
    for old_vid, new_vid in video_mapping.items():
        original, target = source['videos'][old_vid], project['videos'].get(new_vid)
        if not target or target.get('status') != 'ready':
            raise ValueError('Every mapped target video must belong to this project and finish indexing.')
        if not original.get('source_hash') or original['source_hash'] != target.get('source_hash'):
            raise ValueError('The mapped video SHA-256 must match the original recording exactly.')
        if any(original.get(k) != target.get(k) for k in ('width', 'height', 'frame_count')):
            raise ValueError('Video dimensions or frame count do not match the exported video')
        ledger = (json.loads(r['data']) for r in c.execute('SELECT data FROM frames WHERE video_id=? ORDER BY frame_index', (new_vid,)))
        signature = lambda f: tuple(f[k] for k in ('frame_index', 'pts', 'time_base_num', 'time_base_den'))
        if any(a is None or b is None or signature(a) != signature(b)
               for a, b in zip_longest(ledger, source['frames'][old_vid])):
            raise ValueError('The mapped source frame ledger differs from the exported recording.')
        cameras.append({'source_video_id': old_vid, 'video_id': new_vid, 'video_name': target['name'],
                        'camera_name': next(cam['name'] for cam in document['session']['cameras'] if cam['video_id'] == old_vid),
                        'existing_tracks': sum(new_vid in vids for vids in scopes.values()),
                        'existing_boxes': existing_boxes.get(new_vid, 0),
                        'imported_tracks': sum(old_vid in vids for vids in imported_scopes.values()),
                        'imported_boxes': imported_boxes.get(old_vid, 0)})
    affected = [{'id': s['id'], 'name': s['name'], 'revision': s['revision'],
                 'video_ids': sorted(cam['video_id'] for cam in s['cameras'] if cam['video_id'] in video_mapping.values())}
                for s in list_sessions(project['id'], c)
                if any(cam['video_id'] in video_mapping.values() for cam in s['cameras'])]
    impact = {'project_revision': project['revision'], 'cameras': cameras, 'affected_sessions': affected}
    # A freshness stamp, not an authorization token: confirmation is invalidated
    # by local annotation edits, mapping changes, or edits to affected sessions.
    impact['replacement_token'] = hashlib.sha256(json.dumps(impact, sort_keys=True).encode()).hexdigest()
    return impact


def import_session_document(pid, document, video_mapping, project_revision, mode='add', replacement_token=''):
    if mode not in ('add', 'replace'):
        raise ValueError('Choose Add or Replace annotations')
    try:
        report = structural_report(document)
    except (KeyError, TypeError, AttributeError, IndexError) as error:
        raise ValueError('Invalid multi-camera annotation structure.') from error
    if not report['passed']:
        raise ValueError('Invalid camera session: ' + '; '.join(e['message'] for e in report['errors'][:5]))
    source = document['annotations']
    with db.transaction() as c:
        project = db.get_state(c, pid)
        if project['revision'] != project_revision:
            raise db.Conflict(project['revision'])
        impact = _mapped_import_impact(c, project, document, video_mapping)
        if mode == 'replace' and replacement_token != impact['replacement_token']:
            raise ValueError('Replacement preview is missing or changed. Preview the mapped cameras and confirm replacement again.')
        changes, identity_map, warnings = [], {}, []
        # Imported rows are newly allocated. Keep existing records read-only and
        # copy only collection maps instead of every existing box for each camera.
        working = {**project, 'state': {key: dict(rows) for key, rows in project['state'].items()}}
        if mode == 'replace':
            for new_vid in video_mapping.values():
                removals = replacement_changes(working, new_vid)
                changes.extend(removals)
                for change in removals:
                    working['state'][change['collection']].pop(change['id'], None)
        working['classes'] = list(dict.fromkeys(project['classes'] + source['classes']))
        if len(working['classes']) > 100:
            raise ValueError('Import would exceed the project limit of 100 classes')
        source_palette = source.get('class_colors', {})
        if not isinstance(source_palette, dict) or any(not isinstance(name, str) or not isinstance(color, str) or not re.fullmatch(r'#[0-9a-fA-F]{6}', color) for name, color in source_palette.items()):
            raise ValueError('Invalid class colors in camera session')
        for old_vid, new_vid in video_mapping.items():
            scoped = _scope_import_state(source, old_vid)
            if not scoped['state']['identities']:
                continue
            preview = preview_native_document(scoped, working, new_vid, 'add',
                                              max_entities=None, max_boxes=None, validate_merged=False)
            new_identities = [ch['id'] for ch in preview['changes'] if ch['collection'] == 'identities']
            for old, new in zip(scoped['state']['identities'], new_identities, strict=True):
                identity_map[(old_vid, old)] = new
            changes.extend(preview['changes'])
            warnings.extend(preview['warnings'])
            for change in preview['changes']:
                working['state'][change['collection']][change['id']] = change['after']
            for name in preview['classes']:
                if name not in working['classes']: working['classes'].append(name)
        people_map = {p['id']: str(uuid.uuid4()) for p in document['session']['people']}
        body = {'name': document['session']['name'],
                'cameras': [{**cam, 'id': str(uuid.uuid4()), 'video_id': video_mapping[cam['video_id']]} for cam in document['session']['cameras']],
                'people': [{**person, 'id': people_map[person['id']]} for person in document['session']['people']],
                'assignments': [{**a, 'video_id': video_mapping[a['video_id']], 'identity_uuid': identity_map[(a['video_id'], a['identity_uuid'])],
                                 'person_uuid': people_map[a['person_uuid']]} for a in document['session']['assignments']]}
        validate_state(working['state'], working['videos'], visible_only=True, structural_only=True)
        for change in changes:
            if change['after'] is None:
                c.execute('DELETE FROM entities WHERE project_id=? AND collection=? AND id=?', (pid, change['collection'], change['id']))
            else:
                c.execute('INSERT INTO entities VALUES(?,?,?,?)', (pid, change['collection'], change['id'], json.dumps(change['after'])))
        if mode == 'replace':
            prune_assignments(c, pid, working['state'])
        palette = dict(project['class_colors'])
        for name in working['classes']:
            if name in source_palette: palette.setdefault(name, source_palette[name])
        for person in working['state']['identities'].values():
            for style in person.get('box_styles', {}).values(): palette.setdefault(style['class_name'], style['color'])
        # Large session imports are one atomic transaction containing bounded
        # history records. No partial camera import can escape a failed commit.
        revision = project_revision
        for offset in range(0, max(len(changes), 1), IMPORT_BATCH_SIZE):
            operation = Operation(id=str(uuid.uuid4()), base_revision=revision,
                                  label='Replace multi-camera annotations' if mode == 'replace' else 'Import multi-camera annotations', changes=changes[offset:offset+IMPORT_BATCH_SIZE])
            revision += 1
            c.execute('INSERT INTO operations VALUES(?,?,?,?,?)', (operation.id, pid, revision, operation.model_dump_json(), db.now()))
        c.execute('UPDATE projects SET revision=?,classes=?,class_colors=? WHERE id=?',
                  (revision, json.dumps(working['classes']), json.dumps(palette), pid))
        session = insert_session(c, pid, body)
        return {'session': session, 'project_revision': revision,
                'mapping': [{'source_video_id': vid, 'source_identity_uuid': old, 'video_id': video_mapping[vid], 'identity_uuid': new} for (vid, old), new in identity_map.items()],
                'warnings': list(dict.fromkeys(warnings)), 'summary': {'cameras': len(body['cameras']), 'tracks': len(identity_map), 'shared_people': len(people_map)}}


@router.post('/api/projects/{pid}/camera-sessions/import')
def import_session(pid: str, file: UploadFile = File(...), video_mapping: str = Form(...), project_revision: int = Form(...),
                   mode: str = Form('add'), replacement_token: str = Form('')):
    try:
        mapping = json.loads(video_mapping)
    except (ValueError, TypeError) as error:
        raise ValueError('Provide an explicit source-to-target video mapping as JSON.') from error
    with read_session_json(file.file) as document:
        return import_session_document(pid, document, mapping, project_revision, mode, replacement_token)


@router.post('/api/projects/{pid}/camera-sessions/import/preview')
def preview_session_import(pid: str, file: UploadFile = File(...), video_mapping: str | None = Form(None)):
    try:
        mapping = json.loads(video_mapping) if video_mapping is not None else None
    except (ValueError, TypeError) as error:
        raise ValueError('Provide an explicit source-to-target video mapping as JSON.') from error
    with read_session_json(file.file) as document:
        return preview_session_document(pid, document, mapping)


def preview_session_document(pid, document, video_mapping=None):
    preview = _preview_session_import(document)
    with db.transaction() as c:
        project = db.get_state(c, pid)
        if video_mapping is not None:
            preview['impact'] = _mapped_import_impact(c, project, document, video_mapping)
    return preview


def _preview_session_import(document):
    try:
        report = structural_report(document)
    except (KeyError, TypeError, AttributeError, IndexError) as error:
        raise ValueError('Invalid multi-camera annotation structure.') from error
    if not report['passed']:
        raise ValueError('Invalid camera session: ' + '; '.join(e['message'] for e in report['errors'][:5]))
    videos = document['annotations']['videos']
    return {'name': document['session']['name'], 'cameras': [
        {**camera, **{key: videos[camera['video_id']].get(key) for key in ('source_hash', 'frame_count', 'width', 'height')},
         'video_name': videos[camera['video_id']]['name']} for camera in document['session']['cameras']],
        'summary': report['summary'], 'warnings': report['warnings']}
