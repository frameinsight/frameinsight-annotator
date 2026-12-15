"""Byte-bounded saves for a complete annotation import and its exact undo/redo.

Ordinary operations retain their 50,000-change cap. An import can contain more
records without being split into partially valid edits or losing one-step undo.
"""
from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from . import db
from .schema import Change, Operation

router = APIRouter()
IMPORT_OPERATION_LIMIT = 256 * 1024 * 1024


class AnnotationImportOperation(Operation):
    changes: list[Change]


def _apply(project_id, raw):
    operation = AnnotationImportOperation.model_validate_json(raw)
    if not operation.compensates and len(raw) > IMPORT_OPERATION_LIMIT - 4096:
        raise HTTPException(413, 'Annotation import needs space for Undo/Redo metadata. Use a smaller video export.')
    return db.apply(project_id, operation)


@router.post('/api/projects/{project_id}/operations/annotation-import')
async def save_annotation_import(project_id: str, request: Request):
    length = request.headers.get('content-length')
    if length and length.isdecimal() and int(length) > IMPORT_OPERATION_LIMIT:
        raise HTTPException(413, 'Annotation import save exceeds 256 MiB. Use a smaller video export.')
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > IMPORT_OPERATION_LIMIT:
            raise HTTPException(413, 'Annotation import save exceeds 256 MiB. Use a smaller video export.')
        raw.extend(chunk)
    # Parsing, validation and the complete database transaction run off the event
    # loop, so status updates can continue while a large import is being saved.
    return await run_in_threadpool(_apply, project_id, raw)
