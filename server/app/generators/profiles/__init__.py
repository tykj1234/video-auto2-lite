# -*- coding: utf-8 -*-
"""Lite 版生成器注册中心。

首版只注册中转 Profile；Seedance2 仅作为 NewApiProfile 的提示词基类保留，
不再对外暴露直连生成器。
"""
from __future__ import annotations

from .base import VideoGeneratorProfile
from .registry import VideoGeneratorRegistry
from .seedance2_profile import Seedance2Profile
from .newapi_profile import NewApiProfile


def _register_all() -> None:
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
