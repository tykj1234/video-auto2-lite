# -*- coding: utf-8 -*-
"""Lite 版生成器注册中心。

首版只接入中转与 Seedance2 Profile；后续新增渠道时在这里注册。
"""
from __future__ import annotations

from .base import VideoGeneratorProfile
from .registry import VideoGeneratorRegistry
from .seedance2_profile import Seedance2Profile
from .newapi_profile import NewApiProfile


def _register_all() -> None:
    VideoGeneratorRegistry.register(Seedance2Profile())
    VideoGeneratorRegistry.register(NewApiProfile())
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
    "NewApiProfile",
    "get_profile",
    "list_profiles",
]
