# -*- coding: utf-8 -*-
"""参考图 EXIF 方向转正（提交侧唯一事实源）。

背景（2026-11-24 实锤，微信图 微信图片_20261123160103_883_5277.jpg）：
  手机/微信收的图常把像素横着存，靠 JPEG 头里的 EXIF Orientation=6 让看图软件
  显示成竖版。但视频模型只认像素矩阵、不认 EXIF 标记——提交侧一路 read_bytes()
  原样上传，模型拿到的就是躺倒的横图（用户看到"参考视频是横着"的根因）。
  更糟：dbseedance 中转站用 PIL 重编码时会把 Orientation 标记抹掉，方向彻底丢失。

本模块把"按 EXIF 转正后重新编码"收敛到一处，供所有提交入口调用：
  - upright_bytes(path)  本地图 → 视觉方向正确的字节（无旋转标记时原样返回）
  - upright_path(path)   本地图 → 转正后临时文件路径（供按路径上传的渠道：dbseedance/图床/shijie）

设计约束：
  1. 不破坏原图：转正写临时文件（带内容指纹缓存，可复用），绝不覆盖用户文件。
  2. 零开销降级：无 EXIF 旋转标记 / 无法读取 / 无 PIL → 原样返回，不额外编码。
  3. 顺序与张数不变：只换字节/路径，不改列表长度与顺序（提示词「图片N」编号依赖顺序）。
  4. asset:// / http(s) / data: 由各入口自行透传，不进本模块。
"""
from __future__ import annotations

import hashlib
import logging
import os
from pathlib import Path
from typing import Optional

logger = logging.getLogger("image_orientation")

# 需要旋转的方向值（PIL/EXIF 标准）：5/6/7/8 = 像素横存 + 标记转 90°
_ROTATE_ORIENTATIONS = (5, 6, 7, 8)
_PIL_FMT = {"jpg": "JPEG", "jpeg": "JPEG", "png": "PNG", "webp": "WEBP"}


def _needs_upright(path: Path) -> bool:
    try:
        from PIL import Image
        with Image.open(path) as im:
            try:
                return int(im.getexif().get(0x0112, 1) or 1) in _ROTATE_ORIENTATIONS
            except Exception:
                return False
    except Exception:
        return False


def upright_bytes(path, *, _test_force: bool = False) -> bytes:
    """读本地图片字节；若带 EXIF 旋转标记则转正后重新编码，否则原样返回。

    _test_force：仅供单元测试绕过"是否需要转正"的检测，验证编码分支。
    """
    p = Path(str(path or ""))
    raw = p.read_bytes()
    if not _test_force and not _needs_upright(p):
        return raw
    try:
        from io import BytesIO
        from PIL import Image, ImageOps
        with Image.open(BytesIO(raw)) as im:
            fixed = ImageOps.exif_transpose(im) or im
            fmt = _PIL_FMT.get(p.suffix.lower().lstrip("."), "JPEG")
            buf = BytesIO()
            if fmt == "JPEG":
                fixed.convert("RGB").save(buf, "JPEG", quality=95)
            else:
                fixed.save(buf, fmt)
            out = buf.getvalue()
        logger.info("[image_orientation] EXIF 转正 %s：%s", p.name,
                    "已转正（临时字节）")
        return out
    except Exception as e:
        # 转正失败绝不阻断生成：退回原始字节（与修复前行为一致）
        logger.warning("[image_orientation] EXIF 转正失败，用原字节 %s: %s", p.name, e)
        return raw


def _cache_dir() -> Path:
    """转正临时文件目录：跟随 video2 数据根。"""
    from paths import data_subdir
    return data_subdir("upright_refs")


def upright_path(path) -> str:
    """本地图 → 视觉方向正确的临时文件路径（不覆盖原图）。

    - 无 EXIF 旋转标记：直接返回原路径（零拷贝、零开销）。
    - 有标记：转正后写入缓存目录，文件名 = 内容指纹 + 后缀；同图复用不重复编码。
    - 失败：返回原路径（降级，不阻断）。

    调用方（如 dbseedance）在任务结束时可不清缓存——文件按内容指纹命名，重复转正
    只会覆盖同一路径，不会无限增长（同一批素材字节固定）。
    """
    p = Path(str(path or ""))
    if not p.is_file():
        return str(path or "")
    if not _needs_upright(p):
        return str(path)
    try:
        raw = p.read_bytes()
        digest = hashlib.sha256(raw).hexdigest()[:20]
        ext = p.suffix.lower() or ".jpg"
        dest = _cache_dir() / f"{digest}{ext}"
        if not dest.exists():
            dest.write_bytes(upright_bytes(p, _test_force=True))
        return str(dest)
    except Exception as e:
        logger.warning("[image_orientation] 转正临时文件失败，用原路径 %s: %s", p.name, e)
        return str(path)


__all__ = ["upright_bytes", "upright_path"]
