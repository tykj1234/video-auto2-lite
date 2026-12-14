# -*- coding: utf-8 -*-
"""参考音频校验与 content[] 项构建。"""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Callable, List, Tuple

from generators.ref_video import probe_video

logger = logging.getLogger("video2.ref_audio")


def _wav_seconds(fh) -> float:
    fh.seek(12)
    byte_rate = 0
    while True:
        chunk = fh.read(8)
        if len(chunk) < 8:
            return 0.0
        chunk_id, chunk_size = chunk[:4], int.from_bytes(chunk[4:8], "little")
        if chunk_id == b"fmt ":
            fmt = fh.read(chunk_size)
            if len(fmt) < 12:
                return 0.0
            byte_rate = int.from_bytes(fmt[8:12], "little")
        elif chunk_id == b"data":
            return chunk_size / byte_rate if byte_rate > 0 else 0.0
        else:
            fh.seek(chunk_size + (chunk_size & 1), 1)


def _mp4_seconds(fh, size: int) -> float:
    def scan(start: int, end: int) -> float:
        pos = start
        while pos + 8 <= end:
            fh.seek(pos)
            head = fh.read(8)
            if len(head) < 8:
                return 0.0
            box_size = int.from_bytes(head[:4], "big")
            box_type = head[4:8]
            if box_size == 1:
                box_size = int.from_bytes(fh.read(8), "big")
                body = pos + 16
            else:
                body = pos + 8
            if box_size <= 0:
                return 0.0
            if box_type == b"moov":
                return scan(body, min(pos + box_size, end))
            if box_type == b"mvhd":
                data = fh.read(min(32, pos + box_size - body))
                if not data:
                    return 0.0
                if data[0] == 1 and len(data) >= 32:
                    timescale = int.from_bytes(data[20:24], "big")
                    duration = int.from_bytes(data[24:32], "big")
                elif len(data) >= 20:
                    timescale = int.from_bytes(data[12:16], "big")
                    duration = int.from_bytes(data[16:20], "big")
                else:
                    return 0.0
                return duration / timescale if timescale else 0.0
            pos += box_size
        return 0.0

    return scan(0, size)


def _mp3_seconds(fh, size: int) -> float:
    head = fh.read(10)
    offset = 0
    if head[:3] == b"ID3" and len(head) >= 10:
        tag_size = ((head[6] & 0x7F) << 21) | ((head[7] & 0x7F) << 14) \
            | ((head[8] & 0x7F) << 7) | (head[9] & 0x7F)
        offset = 10 + tag_size
    fh.seek(offset)
    buf = fh.read(8192)
    index = 0
    while index < len(buf) - 4:
        if buf[index] == 0xFF and (buf[index + 1] & 0xE0) == 0xE0:
            break
        index += 1
    else:
        return 0.0

    version = (buf[index + 1] >> 3) & 0x03   # 3=MPEG1, 2=MPEG2, 0=MPEG2.5
    layer = (buf[index + 1] >> 1) & 0x03
    bitrate_index = (buf[index + 2] >> 4) & 0x0F
    rate_index = (buf[index + 2] >> 2) & 0x03
    padding = (buf[index + 2] >> 1) & 0x01
    if layer != 1:
        return 0.0
    v1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    v2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
    rates = {3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000]}
    bitrate = (v1 if version == 3 else v2)[bitrate_index] * 1000
    sample_rate = rates.get(version, [0, 0, 0])[rate_index]
    if not bitrate or not sample_rate:
        return 0.0
    samples = 1152 if version == 3 else 576
    frame_len = int(samples / 8 * bitrate / sample_rate) + padding

    fh.seek(offset + index)
    body = fh.read(max(frame_len, 200))
    tag_pos = body.find(b"Xing")
    if tag_pos < 0:
        tag_pos = body.find(b"Info")
    if tag_pos >= 0 and len(body) >= tag_pos + 12:
        flags = int.from_bytes(body[tag_pos + 4:tag_pos + 8], "big")
        if flags & 0x0001:
            frames = int.from_bytes(body[tag_pos + 8:tag_pos + 12], "big")
            if frames:
                return frames * samples / sample_rate
    return (size - offset) * 8 / bitrate


def probe_audio_seconds(path: Path) -> float:
    """不依赖 ffmpeg 读取音频时长（wav/mp3/m4a）；识别不了返回 0.0。"""
    duration, _, _ = probe_video(path)
    if duration:
        return duration
    try:
        size = path.stat().st_size
        with path.open("rb") as fh:
            head = fh.read(12)
            if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
                return _wav_seconds(fh)
            if head[4:8] == b"ftyp":
                return _mp4_seconds(fh, size)
            if head[:4] in (b"OggS", b"fLaC"):
                return 0.0
            fh.seek(0)
            return _mp3_seconds(fh, size)
    except Exception:
        return 0.0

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
        duration = probe_audio_seconds(path)
        logger.info("参考音频 %d/%d %s 时长 %.2fs", index, len(paths), path.name, duration)
        if duration and duration > max_per_file_sec:
            raise RefAudioError(
                f"参考音频 {path.name} 时长 {duration:.1f}s，超过上限 {max_per_file_sec:g}s"
            )
        if duration and duration < MIN_PER_FILE_SEC:
            # 短音效上游未必拒绝，只提示不拦截
            logger.warning(
                "参考音频 %s 时长 %.2fs 低于建议下限 %gs，仍会提交",
                path.name, duration, MIN_PER_FILE_SEC,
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
