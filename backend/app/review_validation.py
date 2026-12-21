"""Structural checks on saved annotation JSON, without visual or class assumptions."""
import json
import math
from collections import defaultdict
from fractions import Fraction
from .attributes import missing_attributes
from .schema import MODELS, validate_state
from .geometry import box_items, box_style
from .visibility import presence_intervals

LIMITATION = 'Validation checks JSON structure, coordinates, IDs, class references and internal consistency. It does not judge box placement, image bounds, class containment or whether annotations match real objects.'


def numeric_box(box):
    return isinstance(box, (list, tuple)) and len(box) == 4 and all(type(x) in (int, float) and math.isfinite(x) for x in box)


def group_warnings(warnings):
    """Compress repeated containment notes without losing affected frame ranges."""
    grouped, other = {}, []
    for item in warnings:
        if item['code'] != 'visible_outside_extended':
            other.append(item); continue
        key = (item['code'], item.get('identity_uuid'), item.get('person_id'), item['message'])
        grouped.setdefault(key, []).append(item)
    result = list(other)
    for items in grouped.values():
        run = None
        for item in sorted(items, key=lambda row: row['frame_index']):
            if run and item['frame_index'] == run['end_frame_index'] + 1:
                run['end_frame_index'] = item['frame_index']; run['occurrences'] += 1
            else:
                run = {**item, 'end_frame_index': item['frame_index'], 'occurrences': 1}; result.append(run)
    for item in result:
        if item.get('occurrences', 1) > 1:
            item['message'] = f'Frames {item["frame_index"]}–{item["end_frame_index"]} ({item["occurrences"]} frames): ' + item['message']
    return sorted(result, key=lambda row: (row.get('frame_index', -1), row.get('person_id') or 0, row['code']))


def validate_document(document, *, check_serialization=True):
    errors, warnings, checks = [], [], []
    def error(code, message, **location): errors.append({'code': code, 'message': message, **location})
    def check(name, before): checks.append({'name': name, 'passed': len(errors) == before})
    before = len(errors)
    if check_serialization:
        try: json.loads(json.dumps(document, allow_nan=False, ensure_ascii=False))
        except (ValueError, TypeError) as e: error('json_serialization', f'The annotation document cannot be serialized as JSON: {e}')
    check('JSON serialization', before)
    before = len(errors)
    if document.get('format') != 'frameinsight.annotations' or document.get('schema_version') != 3:
        error('document_schema', 'The annotation document must use the supported Frameinsight JSON schema.')
    project = document.get('project', {})
    if not isinstance(project, dict) or not isinstance(project.get('id'), str) or not project.get('id') or type(project.get('revision')) is not int or project.get('revision', -1) < 0:
        error('project_reference', 'The annotation document needs a project ID and a valid saved revision.')
    classes = document.get('classes', [])
    valid_catalog = isinstance(classes, list) and len(classes) <= 100 and all(isinstance(name, str) and name.strip() == name and 0 < len(name) <= 80 for name in classes)
    if not valid_catalog or len(set(classes)) != len(classes):
        error('class_catalog', 'Class names must be unique, non-empty strings of at most 80 characters.')
    check('Annotation schema, project revision and class catalog', before)
    state, videos, ledgers = document.get('state', {}), document.get('videos', {}), document.get('frames', {})
    before = len(errors)
    for collection, model in MODELS.items():
        for key, value in state.get(collection, {}).items():
            try:
                model.model_validate(value)
                if value.get('id') != key: raise ValueError('Entity key and ID differ')
            except (ValueError, TypeError) as e: error('entity_schema', f'{collection}: {e}', entity_id=key)
    if valid_catalog:
        for ident, identity in state.get('identities', {}).items():
            styles = identity.get('box_styles', {}) if isinstance(identity, dict) else {}
            for key, style in (styles.items() if isinstance(styles, dict) else []):
                if isinstance(key, str) and key.startswith('class:') and (not isinstance(style, dict) or style.get('class_name') not in classes):
                    error('unknown_class', 'A track class is missing from the project class catalog.', identity_uuid=ident)
        for gap in state.get('intervals', {}).values():
            key = (gap.get('geometry') or '') if isinstance(gap, dict) else ''
            if isinstance(key, str) and key.startswith('class:') and key[6:] not in classes:
                error('unknown_class', 'A hidden interval class is missing from the project class catalog.', identity_uuid=gap.get('identity_uuid'))
    schema_invalid = any(item['code'] == 'entity_schema' for item in errors)
    try: validate_state(state, videos, visible_only=True, structural_only=True)
    except (ValueError, TypeError, KeyError, IndexError, AttributeError) as e: error('domain_integrity', str(e))
    check('Boxes, classes, identities, segments, gaps and links', before)
    if schema_invalid:
        return {'passed': False, 'errors': errors, 'warnings': [], 'checks': checks,
                'summary': {'people': 0, 'frames': 0, 'boxes': 0}, 'limitation': LIMITATION}
    before = len(errors)
    annotated = defaultdict(list)
    for o in state.get('observations', {}).values():
        if any(box_items(o)):
            annotated[o['video_id'], o['identity_uuid']].append(o['frame_index'])
    completion = {}
    if state.get('object_types') and not errors:
        incomplete = set()
        for vid, ident, frame, field in missing_attributes(state, annotated):
            incomplete.add((vid, ident))
            number = state['identities'][ident].get('person_id')
            error('missing_attribute', f'Track {number} needs an answer for {field}.', video_id=vid,
                  identity_uuid=ident, person_id=number, frame_index=frame)
        completion = {'tracks_complete': len(annotated) - len(incomplete), 'tracks_incomplete': len(incomplete)}
        check('Object types and required attributes', before)
        before = len(errors)
    ids = {}
    for vid, ident in annotated:
        person = state.get('identities', {}).get(ident, {})
        number = person.get('person_id')
        first_frame = min(annotated[vid, ident])
        if type(number) is not int or number <= 0:
            error('missing_person_id', 'Assign a positive numeric person ID before finishing.', video_id=vid, identity_uuid=ident, frame_index=first_frame)
        elif (vid, number) in ids:
            error('duplicate_person_id', f'Person ID {number} belongs to more than one identity in this video.', video_id=vid, identity_uuid=ident, person_id=number, frame_index=first_frame)
        else: ids[(vid, number)] = ident
    check('Positive person IDs unique within each video', before)
    before = len(errors)
    times = {}
    for vid, video in videos.items():
        ledger = ledgers.get(vid, [])
        if video.get('status') != 'ready': error('video_not_ready', 'The source video must finish indexing.', video_id=vid)
        count = video.get('frame_count', 0)
        if not isinstance(count, int) or count <= 0: error('frame_count', 'The source video has no valid frame count.', video_id=vid)
        if [f.get('frame_index') for f in ledger] != list(range(count)):
            error('frame_ledger', 'The frame ledger must contain every source frame once, in order.', video_id=vid)
        last = None
        for f in ledger:
            n = f.get('frame_index')
            try:
                if type(f['pts']) is not int or type(f['time_base_num']) is not int or type(f['time_base_den']) is not int or f['time_base_num'] <= 0 or f['time_base_den'] <= 0:
                    raise ValueError('Missing or invalid source timestamp')
                timestamp = Fraction(f['pts'] * f['time_base_num'], f['time_base_den'])
                seconds = f.get('seconds')
                if not isinstance(seconds, (float, int)) or not math.isfinite(seconds) or abs(float(timestamp)-seconds) > 1e-6:
                    raise ValueError('Seconds do not match source PTS and time base')
                if last is not None and timestamp <= last: raise ValueError('Source timestamps are not strictly increasing')
                times[(vid, n)] = float(timestamp); last = timestamp
            except (ValueError, TypeError, KeyError, ZeroDivisionError) as e:
                error('frame_timestamp', str(e), video_id=vid, frame_index=n)
    check('Complete source frame ledger and timestamps', before)
    before = len(errors)
    expected, expected_frames = {}, {}
    for o in state.get('observations', {}).values():
        vid, frame, ident = o.get('video_id'), o.get('frame_index'), o.get('identity_uuid')
        person = state.get('identities', {}).get(ident, {})
        number = person.get('person_id')
        common = (vid, frame, ident)
        expected_frames[common] = o
        frame_classes = set()
        for geometry, box in box_items(o):
            if not numeric_box(box): error('invalid_box', 'A box must have four finite numeric coordinates.', frame_index=frame, identity_uuid=ident)
            style = box_style(person, geometry, document.get('class_colors'))
            if style['class_name'] in frame_classes:
                error('duplicate_frame_class', 'One track has more than one box for the same class on this frame.', frame_index=frame, identity_uuid=ident)
            frame_classes.add(style['class_name'])
            if geometry.startswith('class:') and (not valid_catalog or geometry[6:] not in classes):
                error('unknown_class', 'A named box class is missing from the project class catalog.', frame_index=frame, identity_uuid=ident)
            provenance = o.get('provenance', {}).get(geometry, {})
            generated = provenance.get('origin') in ('interpolated', 'model_track', 'copied_track') and not provenance.get('human_corrected')
            expected[(*common, geometry)] = {'observation_id': o.get('id'), 'person_id': number, 'track_id': number, 'box_xyxy': box,
                'class_name': style['class_name'], 'color': style['color'], 'class_key': geometry, 'geometry_name': geometry,
                'box_type': 'person_extended' if geometry == 'person_ext' else geometry,
                'origin': provenance.get('origin'), 'human_corrected': provenance.get('human_corrected', False),
                'annotation_type': ('interpolated' if provenance.get('origin') == 'interpolated' else 'generated') if generated else 'keyframe', 'presence': 'present',
                'protected_from_interpolation': o['review_state'] == 'approved' or not generated,
                'timestamp_seconds': times.get((vid, frame))}
    seen = set()
    for row in document.get('annotation_index', []):
        key = (row.get('video_id'), row.get('frame_index'), row.get('identity_uuid'), row.get('class_key'))
        target = expected.get(key)
        if key in seen or target is None or any(row.get(k) != v for k, v in (target or {}).items()):
            error('annotation_index_mismatch', 'The exported box index differs from the saved annotations.', frame_index=row.get('frame_index'), identity_uuid=row.get('identity_uuid'))
        else:
            b = target['box_xyxy']
            if numeric_box(b) and row.get('box_xywh') != [b[0], b[1], b[2]-b[0], b[3]-b[1]]:
                error('annotation_xywh_mismatch', 'Exported xywh coordinates differ from xyxy.', frame_index=row.get('frame_index'))
        seen.add(key)
    if seen != set(expected): error('annotation_index_count', 'The exported box index does not cover every saved box exactly once.')
    seen_frames = set()
    for row in document.get('frame_annotations', []):
        key = (row.get('video_id'), row.get('frame_index'), row.get('identity_uuid'))
        o = expected_frames.get(key)
        if key in seen_frames or not o or row.get('observation_id') != o.get('id') or row.get('boxes') != dict(box_items(o)) or row.get('person_id') != state.get('identities', {}).get(key[2], {}).get('person_id') or row.get('track_id') != row.get('person_id') or row.get('timestamp_seconds') != times.get(key[:2]):
            error('paired_box_identity', 'The per-class box rows do not share the saved identity and observation.', frame_index=row.get('frame_index'))
        seen_frames.add(key)
    if seen_frames != set(expected_frames): error('paired_box_count', 'A track/frame box row is missing or duplicated.')
    expected_summary = {'videos':len(videos),'people':len(state.get('identities',{})), 'observations':len(state.get('observations',{})),
                        'visible_boxes':sum(k[3]=='person_visible' for k in expected),'extended_boxes':sum(k[3]=='person_ext' for k in expected), 'boxes':len(expected),
                        'boxes_by_class':{key:sum(k[3] == key for k in expected) for key in sorted({k[3] for k in expected})},
                        'frames_in_ledger':sum(len(v) for v in ledgers.values())}
    if any(document.get('summary',{}).get(k)!=v for k,v in expected_summary.items()):error('summary_counts', 'Exported summary counts differ from the saved annotations and frame ledger.')
    try:
        if document.get('presence_intervals') != presence_intervals(state, videos):
            error('presence_intervals', 'Exported per-class presence differs from saved boxes and gaps.')
    except (ValueError, TypeError, KeyError, IndexError) as e:
        error('presence_intervals', f'Could not derive per-class presence: {e}')
    check('Exported index, class presence and shared track identity consistency', before)
    grouped_warnings = group_warnings(warnings)
    return {'passed': not errors, 'errors': errors, 'warnings': grouped_warnings, 'checks': checks,
            'summary': {**completion, 'people': len(annotated), 'frames': sum(v.get('frame_count', 0) for v in videos.values()), 'boxes': len(expected),
                        'warning_occurrences': len(warnings), 'warning_groups':len(grouped_warnings),
                        'visible_boxes': sum(k[3] == 'person_visible' for k in expected), 'extended_boxes': sum(k[3] == 'person_ext' for k in expected)},
            'limitation': LIMITATION}
