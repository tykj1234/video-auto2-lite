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


def relay_ref_audio_cap(model_id: str) -> int:
    """读中转动态能力里的参考音频上限。

    判定口径：`audio == true` 或 `ref_audio_cap > 0` 任一成立即视为支持；
    上游只给布尔没给数量时，按保守默认 1 段处理，避免把「支持但没写数量」误判成不支持。
    """
    try:
        from model_catalog import models_for_active
        entry = models_for_active().get(str(model_id or "").strip()) or {}
        caps = entry.get("capabilities")
        if not isinstance(caps, dict):
            return 0
        cap = max(0, int(caps.get("ref_audio_cap") or 0))
        if cap > 0:
            return cap
        audio_flag = caps.get("audio")
        if audio_flag is True or str(audio_flag).strip().lower() in ("1", "true", "yes"):
            return 1
        return 0
    except (TypeError, ValueError):
        return 0
    except Exception:
        return 0


def audio_limits(model_id: str) -> dict:
    """按模型家族返回音频时长限制：Seedance 2.5 单段/总计 30s，其余 15s。"""
    low = str(model_id or "").strip().lower()
    if "seedance-2-5" in low or "seedance-2.5" in low or "seedance-2_5" in low:
        return {"max_total_sec": 30.0, "max_per_file_sec": 30.0}
    return {"max_total_sec": 15.0, "max_per_file_sec": 15.0}


def audio_can_standalone(model_id: str) -> bool:
    """Seedance 2.5 系列允许只传音频；2.0 及其它必须搭配参考图/视频。"""
    low = str(model_id or "").strip().lower()
    return "seedance-2-5" in low or "seedance-2.5" in low or "seedance-2_5" in low


class RefAudioError(RuntimeError):
    pass


def build_items(
    paths: List[str],
    uploader: Callable[[str], str],
    require_image: bool = True,
    has_image: bool = False,
    max_files: int = MAX_AUDIO_FILES,
    max_total_sec: float = MAX_TOTAL_SEC,
    max_per_file_sec: float = MAX_PER_FILE_SEC,
) -> Tuple[List[dict], dict]:
    if not paths:
        return [], {"count": 0, "total_sec": 0.0}
    if require_image and not has_image:
        raise RefAudioError("参考音频必须搭配至少一张参考图或参考视频使用")
    if len(paths) > max_files:
        raise RefAudioError(f"参考音频最多 {max_files} 段")

    items: List[dict] = []
    total = 0.0
    for index, src in enumerate(paths, 1):
        path = Path(str(src or "")).expanduser()
        if not path.is_file():
            raise RefAudioError(f"参考音频文件不存在：{src}")
        duration, _, _ = probe_video(path)
        if duration and not (MIN_PER_FILE_SEC <= duration <= max_per_file_sec):
            raise RefAudioError(
                f"参考音频 {path.name} 时长 {duration:.1f}s，要求 "
                f"{MIN_PER_FILE_SEC:g}–{max_per_file_sec:g}s"
            )
        if duration:
            total += duration
            if total > max_total_sec:
                raise RefAudioError(f"参考音频总时长 {total:.1f}s 超过 {max_total_sec:g}s")
        url = str(uploader(str(path)) or "").strip()
        if not url:
            raise RefAudioError(f"参考音频上传未返回公网 URL：{path.name}")
        items.append(
            {
                "type": "audio_url",
                "audio_url": {"url": url},
                "role": "reference_audio",
            }
        )

    logger.info("参考音频 %d 段，总时长 %.1fs", len(items), total)
    return items, {"count": len(items), "total_sec": total}
