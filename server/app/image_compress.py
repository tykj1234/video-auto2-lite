# -*- coding: utf-8 -*-
"""参考图本地压缩：只在本地服务端处理，不把大图塞进上游 JSON。"""
from __future__ import annotations

from io import BytesIO

from PIL import Image, ImageOps, UnidentifiedImageError

MAX_IMAGE_BYTES = 10 * 1024 * 1024
HARD_IMAGE_BYTES = 100 * 1024 * 1024


class ImageCompressError(RuntimeError):
    pass


def compress_image_bytes(data: bytes, filename: str = "") -> tuple[bytes, str, str]:
    """返回 (bytes, suffix, content_type)，保证结果不超过 10MB。

    仅用于超过 10MB 的参考图；会纠正 EXIF 方向，动图取首帧，透明图转 WebP，
    非透明图转 JPEG。压缩后仍超限则抛错，不静默接受。
    """
    try:
        with Image.open(BytesIO(data)) as source:
            source = ImageOps.exif_transpose(source)
            if getattr(source, "is_animated", False):
                source.seek(0)
            source.load()
            has_alpha = source.mode in ("RGBA", "LA") or (
                source.mode == "P" and "transparency" in source.info
            )
            image = source.convert("RGBA" if has_alpha else "RGB")
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise ImageCompressError("图片无法解析，不能自动压缩") from exc

    for max_side in (4096, 3072, 2048, 1536, 1024):
        resized = image.copy()
        resized.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
        for quality in (90, 85, 80, 75, 70, 60):
            output = BytesIO()
            if has_alpha:
                resized.save(output, format="WEBP", quality=quality, method=6)
                suffix, content_type = ".webp", "image/webp"
            else:
                resized.save(
                    output,
                    format="JPEG",
                    quality=quality,
                    optimize=True,
                    progressive=True,
                )
                suffix, content_type = ".jpg", "image/jpeg"
            result = output.getvalue()
            if len(result) <= MAX_IMAGE_BYTES:
                return result, suffix, content_type

    raise ImageCompressError("图片超过 10MB，自动压缩后仍超限，请手动缩小尺寸后重试")
