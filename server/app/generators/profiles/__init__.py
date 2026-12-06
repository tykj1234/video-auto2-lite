# -*- coding: utf-8 -*-
"""Lite 版生成器注册中心。

首版只接入官转中转与 Seedance2 Profile；后续新增渠道时在这里注册。
"""
from __future__ import annotations

from .base import VideoGeneratorProfile
from .registry import VideoGeneratorRegistry
from .seedance2_profile import Seedance2Profile
from .fengping_profile import FengpingProfile


def _register_all() -> None:
    VideoGeneratorRegistry.register(Seedance2Profile())
    VideoGeneratorRegistry.register(FengpingProfile())
    VideoGeneratorRegistry.lock()


_register_all()


def get_profile(kind: str) -> VideoGeneratorProfile | None:
    return VideoGeneratorRegistry.get(kind)


def list_profiles():
    return VideoGeneratorRegistry.labels()


__all__ = [
    "VideoGeneratorProfile",
    "VideoGeneratorRegistry",
    "Seedance2Profile",
    "FengpingProfile",
    "get_profile",
    "list_profiles",
]
