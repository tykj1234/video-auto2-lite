# -*- coding: utf-8 -*-
"""参考音频校验与 content[] 项构建。"""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Callable, List, Tuple

from generators.ref_video import probe_video

logger = logging.getLogger("video2.ref_audio")

MAX_AUDIO_FILES = 3
MAX_TOTAL_SEC = 15.0
MAX_PER_FILE_SEC = 15.0
MIN_PER_FILE_SEC = 2.0


class RefAudioError(RuntimeError):
    pass


def build_items(
    paths: List[str],
    uploader: Callable[[str], str],
    require_image: bool = True,
    has_image: bool = False,
) -> Tuple[List[dict], dict]:
    if not paths:
        return [], {"count": 0, "total_sec": 0.0}
    if require_image and not has_image:
        raise RefAudioError("参考音频必须搭配至少一张参考图使用")
    if len(paths) > MAX_AUDIO_FILES:
        raise RefAudioError(f"参考音频最多 {MAX_AUDIO_FILES} 段")

    items: List[dict] = []
    total = 0.0
    for index, src in enumerate(paths, 1):
        path = Path(str(src or "")).expanduser()
        if not path.is_file():
            raise RefAudioError(f"参考音频文件不存在：{src}")
        duration, _, _ = probe_video(path)
        if duration and not (MIN_PER_FILE_SEC <= duration <= MAX_PER_FILE_SEC):
            raise RefAudioError(
                f"参考音频 {path.name} 时长 {duration:.1f}s，要求 "
                f"{MIN_PER_FILE_SEC:g}–{MAX_PER_FILE_SEC:g}s"
            )
        if duration:
            total += duration
            if total > MAX_TOTAL_SEC:
                raise RefAudioError(f"参考音频总时长 {total:.1f}s 超过 {MAX_TOTAL_SEC:g}s")
        url = str(uploader(str(path)) or "").strip()
        if not url:
            raise RefAudioError(f"参考音频上传未返回公网 URL：{path.name}")
        items.append(
            {
                "type": "audio_url",
                "audio_url": {"url": url},
                "role": "reference_audio",
                "id": f"音频{index}",
            }
        )

    logger.info("参考音频 %d 段，总时长 %.1fs", len(items), total)
    return items, {"count": len(items), "total_sec": total}
