# -*- coding: utf-8 -*-
"""纯 Python 解析 MP4/MOV 元数据（时长、宽、高），不依赖 ffmpeg。

电脑版安装包默认不带 ffmpeg；参考视频校验和本机转写都用这里兜底，
避免探测失败后跳过长/宽校验。
"""
from __future__ import annotations

import mmap
import os
import struct
from typing import Iterator, Tuple


def _iter_boxes(buf, start: int, end: int) -> Iterator[Tuple[str, int, int]]:
    """遍历 [start, end) 内的 MP4 box，产出 (类型, 内容起点, box 终点)。"""
    pos = start
    while pos + 8 <= end:
        size, raw_type = struct.unpack_from(">I4s", buf, pos)
        header = 8
        if size == 1:
            if pos + 16 > end:
                return
            size = struct.unpack_from(">Q", buf, pos + 8)[0]
            header = 16
        elif size == 0:
            size = end - pos
        if size < header or pos + size > end:
            return
        yield raw_type.decode("latin-1"), pos + header, pos + size
        pos += size


def _mvhd_duration(buf, body: int, end: int) -> float:
    if end - body < 20:
        return 0.0
    version = buf[body]
    if version == 1:
        if end - body < 32:
            return 0.0
        timescale = struct.unpack_from(">I", buf, body + 20)[0]
        duration = struct.unpack_from(">Q", buf, body + 24)[0]
    else:
        timescale = struct.unpack_from(">I", buf, body + 12)[0]
        duration = struct.unpack_from(">I", buf, body + 16)[0]
    return duration / timescale if timescale else 0.0


def _tkhd_size(buf, body: int, end: int) -> Tuple[int, int]:
    """tkhd 末尾的 width/height 是 16.16 定点数。"""
    if end - body < 84:
        return 0, 0
    version = buf[body]
    if version == 1:
        if end - body < 96:
            return 0, 0
        width = struct.unpack_from(">I", buf, body + 88)[0]
        height = struct.unpack_from(">I", buf, body + 92)[0]
    else:
        width = struct.unpack_from(">I", buf, body + 76)[0]
        height = struct.unpack_from(">I", buf, body + 80)[0]
    return width >> 16, height >> 16


def probe_mp4(path) -> Tuple[float, int, int]:
    """返回 (时长秒, 宽, 高)；无法解析时返回 (0.0, 0, 0)。"""
    try:
        with open(path, "rb") as handle:
            size = os.fstat(handle.fileno()).st_size
            if size < 16:
                return 0.0, 0, 0
            with mmap.mmap(handle.fileno(), 0, access=mmap.ACCESS_READ) as buf:
                duration = 0.0
                width = 0
                height = 0
                for box_type, body, end in _iter_boxes(buf, 0, size):
                    if box_type != "moov":
                        continue
                    for child_type, child_body, child_end in _iter_boxes(buf, body, end):
                        if child_type == "mvhd":
                            duration = _mvhd_duration(buf, child_body, child_end)
                        elif child_type == "trak":
                            for leaf_type, leaf_body, leaf_end in _iter_boxes(buf, child_body, child_end):
                                if leaf_type != "tkhd":
                                    continue
                                w, h = _tkhd_size(buf, leaf_body, leaf_end)
                                if w * h > width * height:
                                    width, height = w, h
                return duration, width, height
    except Exception:
        return 0.0, 0, 0
