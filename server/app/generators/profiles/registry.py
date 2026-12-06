#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""视频生成器注册表：kind → VideoGeneratorProfile。

业务层通过 ``VideoGeneratorRegistry.get(kind)`` 取 Profile，替代硬编码 if/elif。
新增模型：新建 Profile 子类 + 在这里 register 一行即可。

启动时由 ``generators/profiles/__init__.py`` 统一注册，避免循环导入。
"""

from __future__ import annotations

import logging
from typing import Dict, List, Optional

from .base import VideoGeneratorProfile

logger = logging.getLogger("vimax_backend.generator_registry")


class VideoGeneratorRegistry:
    """生成器注册表（类级单例）。"""

    _profiles: Dict[str, VideoGeneratorProfile] = {}
    _locked = False

    @classmethod
    def register(cls, profile: VideoGeneratorProfile) -> None:
        if cls._locked:
            raise RuntimeError("VideoGeneratorRegistry 已锁定，不能再注册")
        if not profile.kind:
            raise ValueError(f"Profile {type(profile).__name__} 缺少 kind")
        cls._profiles[profile.kind] = profile
        logger.info("[generator_registry] 注册生成器: %s (%s)", profile.kind, profile.label)

    @classmethod
    def lock(cls) -> None:
        """防止运行期误注册。启动阶段注册完毕后调用。"""
        cls._locked = True

    @classmethod
    def get(cls, kind: str) -> Optional[VideoGeneratorProfile]:
        return cls._profiles.get((kind or "").lower())

    @classmethod
    def all(cls) -> List[VideoGeneratorProfile]:
        return list(cls._profiles.values())

    @classmethod
    def labels(cls) -> List[Dict]:
        """前端生成器下拉数据源。"""
        return [p.describe() for p in cls._profiles.values()]

    @classmethod
    def has(cls, kind: str) -> bool:
        return (kind or "").lower() in cls._profiles
