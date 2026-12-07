# -*- coding: utf-8 -*-
"""参考素材上传：图片 / 视频 / 音频。"""
from __future__ import annotations

import uuid
from pathlib import Path
from typing import Callable

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import JSONResponse

from api.auth import require_access_token
from paths import UPLOADS_DIR
from storage.database import (
    create_audio_reference,
    create_reference,
    create_video_reference,
)

router = APIRouter(prefix="/api/v1", tags=["reference-media"])

_IMAGE_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".gif": "image/gif",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
}
_VIDEO_TYPES = {".mp4": "video/mp4", ".mov": "video/quicktime"}
_AUDIO_TYPES = {".mp3": "audio/mpeg", ".wav": "audio/wav"}

_IMAGE_MAX = 10 * 1024 * 1024
_VIDEO_MAX = 50 * 1024 * 1024
_AUDIO_MAX = 15 * 1024 * 1024


def _create_image(filename: str, path: str, content_type: str, size: int, media_id: str):
    return create_reference(
        filename=filename,
        path=path,
        content_type=content_type,
        size=size,
        reference_id=media_id,
    )


async def _save(
    file: UploadFile,
    *,
    types: dict,
    max_bytes: int,
    prefix: str,
    error_text: str,
    create: Callable,
) -> dict:
    suffix = Path(file.filename or "").suffix.lower()
    content_type = types.get(suffix)
    if not content_type:
        raise HTTPException(status_code=400, detail=error_text)
    data = await file.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise HTTPException(
            status_code=400,
            detail=f"文件不能超过 {max_bytes // (1024 * 1024)}MB",
        )
    if not data:
        raise HTTPException(status_code=400, detail="上传文件为空")

    media_id = f"{prefix}_{uuid.uuid4().hex}"
    path = UPLOADS_DIR / f"{media_id}{suffix}"
    path.write_bytes(data)
    create(
        filename=file.filename or path.name,
        path=str(path),
        content_type=content_type,
        size=len(data),
        media_id=media_id,
    )
    return {
        "reference_id": media_id,
        "filename": file.filename or path.name,
        "size": len(data),
    }


@router.post("/reference-images", dependencies=[Depends(require_access_token)])
async def upload_reference_image(file: UploadFile = File(...)):
    return JSONResponse(
        await _save(
            file,
            types=_IMAGE_TYPES,
            max_bytes=_IMAGE_MAX,
            prefix="ref",
            error_text="仅支持 jpg/jpeg/png/webp/bmp/gif",
            create=_create_image,
        )
    )


@router.post("/reference-videos", dependencies=[Depends(require_access_token)])
async def upload_reference_video(file: UploadFile = File(...)):
    return JSONResponse(
        await _save(
            file,
            types=_VIDEO_TYPES,
            max_bytes=_VIDEO_MAX,
            prefix="refv",
            error_text="仅支持 mp4/mov 参考视频",
            create=create_video_reference,
        )
    )


@router.post("/reference-audios", dependencies=[Depends(require_access_token)])
async def upload_reference_audio(file: UploadFile = File(...)):
    return JSONResponse(
        await _save(
            file,
            types=_AUDIO_TYPES,
            max_bytes=_AUDIO_MAX,
            prefix="refa",
            error_text="仅支持 mp3/wav 参考音频",
            create=create_audio_reference,
        )
    )
