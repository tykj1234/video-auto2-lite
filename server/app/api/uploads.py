# -*- coding: utf-8 -*-
"""参考素材上传：图片 / 视频 / 音频。"""
from __future__ import annotations

import uuid
from io import BytesIO
from pathlib import Path
from typing import Callable

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import JSONResponse, Response
from PIL import Image, ImageOps, UnidentifiedImageError

from api.auth import require_access_token
from image_compress import HARD_IMAGE_BYTES, ImageCompressError, compress_image_bytes
from paths import UPLOADS_DIR
from storage.database import (
    create_audio_reference,
    create_reference,
    create_video_reference,
    get_audio_reference,
    get_reference,
    get_video_reference,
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
_IMAGE_HARD_MAX = HARD_IMAGE_BYTES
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


async def _save_image(file: UploadFile) -> dict:
    suffix = Path(file.filename or "").suffix.lower()
    content_type = _IMAGE_TYPES.get(suffix)
    if not content_type:
        raise HTTPException(status_code=400, detail="仅支持 jpg/jpeg/png/webp/bmp/gif/tif/tiff")
    data = await file.read(_IMAGE_HARD_MAX + 1)
    if len(data) > _IMAGE_HARD_MAX:
        raise HTTPException(status_code=400, detail="图片超过 100MB，请先缩小尺寸后再上传")
    if not data:
        raise HTTPException(status_code=400, detail="上传文件为空")

    original_size = len(data)
    compressed = False
    final_data = data
    final_suffix = suffix
    final_type = content_type
    if original_size > _IMAGE_MAX:
        try:
            final_data, final_suffix, final_type = compress_image_bytes(data, file.filename or "")
        except ImageCompressError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        compressed = True

    media_id = f"ref_{uuid.uuid4().hex}"
    path = UPLOADS_DIR / f"{media_id}{final_suffix}"
    path.write_bytes(final_data)
    _create_image(
        filename=file.filename or path.name,
        path=str(path),
        content_type=final_type,
        size=len(final_data),
        media_id=media_id,
    )
    result = {
        "reference_id": media_id,
        "filename": file.filename or path.name,
        "size": len(final_data),
    }
    if compressed:
        result.update({"compressed": True, "original_size": original_size})
    return result


@router.get("/reference-media/{media_id}", dependencies=[Depends(require_access_token)])
def get_reference_media(media_id: str):
    """按 id 取回参考素材元数据；复用旧任务时用来还原素材缩略图。"""
    for kind, getter in (
        ("image", get_reference),
        ("video", get_video_reference),
        ("audio", get_audio_reference),
    ):
        record = getter(media_id)
        if not record:
            continue
        return {
            "reference_id": record.get("id") or media_id,
            "filename": record.get("filename") or "",
            "path": record.get("path") or "",
            "size": int(record.get("size") or 0),
            "kind": kind,
        }
    raise HTTPException(status_code=404, detail="参考素材不存在")


_THUMBNAIL_MAX_SIDE = 400


def _thumbnail_bytes(path: str) -> bytes:
    """用 Pillow 生成 JPEG 缩略图，客户端不再依赖系统解码 WebP 等格式。"""
    with Image.open(path) as source:
        source = ImageOps.exif_transpose(source)
        if getattr(source, "is_animated", False):
            source.seek(0)
        source.load()
        if source.mode in ("RGBA", "LA") or (
            source.mode == "P" and "transparency" in source.info
        ):
            rgba = source.convert("RGBA")
            image = Image.new("RGB", rgba.size, (255, 255, 255))
            image.paste(rgba, mask=rgba.split()[3])
        else:
            image = source.convert("RGB")
    image.thumbnail((_THUMBNAIL_MAX_SIDE, _THUMBNAIL_MAX_SIDE), Image.Resampling.LANCZOS)
    output = BytesIO()
    image.save(output, format="JPEG", quality=85)
    return output.getvalue()


@router.get(
    "/reference-media/{media_id}/thumbnail",
    dependencies=[Depends(require_access_token)],
)
def get_reference_thumbnail(media_id: str):
    record = get_reference(media_id)
    if not record or not record.get("path"):
        raise HTTPException(status_code=404, detail="参考图不存在")
    try:
        data = _thumbnail_bytes(record["path"])
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="参考图文件不存在") from exc
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="参考图无法解析") from exc
    return Response(content=data, media_type="image/jpeg")


@router.post("/reference-images", dependencies=[Depends(require_access_token)])
async def upload_reference_image(file: UploadFile = File(...)):
    return JSONResponse(await _save_image(file))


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
