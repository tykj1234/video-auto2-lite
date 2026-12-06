#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Seedance 2.0（火山方舟 ark）生成器 Profile。

封装 Seedance 2.0 全部差异：
* 提示词：分镜脚本 ``镜头N：画面。{台词}``（含参考图/视频引用）
* 参考图：content 数组 ``role:reference_image``（顺序=提示词 图片N）
* 参考视频：content 数组 ``role:reference_video``（顺序=提示词 视频N）
* 请求体：``model/content/duration/ratio/resolution/generate_audio/watermark``
* 本地参考图 URL：base64 data URI（自包含，无需公网服务器）

复用已有模块：``generators.seedance_prompt.to_seedance_prompt``（提示词）、
``generators.seedance2_generator.Seedance2VideoGenerator``（API 调用）。
"""

from __future__ import annotations

import logging
import mimetypes
import base64
from typing import Dict, List, Optional

from .base import VideoGeneratorProfile

logger = logging.getLogger("seedance2_profile")


class Seedance2Profile(VideoGeneratorProfile):
    kind = "seedance2"
    label = "Seedance 2.0（方舟）"
    supports_ref_images = True
    supports_ref_videos = True   # 最多 3 个，总时长 ≤15s
    min_duration = 4
    max_duration = 15
    aspect_ratios = ["9:16", "16:9", "1:1", "3:4", "4:3"]
    resolutions = ["480p", "720p", "1080p", "4k"]

    # ── 前端元信息（/api/generators 直出，前端不再硬编码）──────────────
    models = [
        {"value": "doubao-seedance-2-0-mini-260615", "label": "Seedance 2.0 Mini（轻量·默认）"},
        {"value": "doubao-seedance-2-0-260128", "label": "Seedance 2.0（标准版）"},
        {"value": "doubao-seedance-2-0-fast-260128", "label": "Seedance 2.0 Fast（快速版）"},
    ]
    ref_image_cap = 9
    duration_steps = [5, 10, 15]
    eta_minutes = 8
    ref_image_hint = ("参考图总计最多 9 张（Seedance 2.0 官方上限，不分类别）；"
                      "支持参考视频 ≤3 个（总时长 ≤15s），提示词用 图片N/视频N 引用")

    # ── 提示词 ────────────────────────────────────────────────────────
    def to_prompt(
        self,
        script: str,
        aspect: str = "9:16",
        ref_images: Optional[List[Dict]] = None,
        ref_videos: Optional[List[Dict]] = None,
        voice: Optional[str] = None,
        duration: Optional[int] = None,
        extra_prompt: Optional[str] = None,
        shot_format: Optional[str] = None,
    ) -> str:
        import re
        from generators.seedance_prompt import to_seedance_prompt, _SUBTITLE_GUARD, ref_inject
        # 参考图统一固定类别序：图片N 编号必须与 L3 上传顺序严格一致
        ref_images = self.order_ref_images(ref_images)
        # 幂等判断：脚本层已产出「镜头N：…{台词}」分镜（LLM 已分镜）时，直接追加人工补充
        # 与字幕约束返回。to_seedance_prompt 内部也有同款幂等门（双保险），这里先拦一层。
        # 2026-12-01：幂等路径原本直接返回、跳过 ref_inject → 参考视频角色标签
        #（运镜/动作/风格/音效）完全无效。此处补注入（有参考视频才调，幂等安全）。
        has_braces = '{' in script and '}' in script
        has_shot = bool(re.search(r'镜头\s*1\s*[：:]', script))
        if has_braces and has_shot:
            if extra_prompt and "【人工补充】" not in script and extra_prompt not in script:
                script = script + "\n" + f"【人工补充】{extra_prompt}"
            if ref_videos:
                script = ref_inject(script, ref_videos)
            if _SUBTITLE_GUARD not in script:
                return script + "\n" + _SUBTITLE_GUARD
            return script
        return to_seedance_prompt(
            script,
            duration=int(duration or 10),
            aspect=aspect or "9:16",
            voice=voice,
            ref_images=ref_images or None,
            ref_videos=ref_videos or None,
            extra_prompt=extra_prompt or "",
            shot_format=shot_format,
        )

    # ── 请求体 ────────────────────────────────────────────────────────
    def build_request(
        self,
        prompt: str,
        duration: int = 10,
        aspect: str = "9:16",
        resolution: str = "720p",
        refs: Optional[Dict[str, List[str]]] = None,
        ref_videos: Optional[Dict[str, List[str]]] = None,
        model: str = "",
    ) -> Dict:
        from generators.seedance2_generator import (
            _clamp_duration, _norm_resolution, _ratio_from_aspect, SEEDANCE2_MODEL,
        )
        ratio = _ratio_from_aspect(aspect)
        duration = _clamp_duration(duration)
        res = _norm_resolution(resolution)
        model_id = model or SEEDANCE2_MODEL

        content = [{"type": "text", "text": prompt}]
        # 参考图顺序 = 提示词 图片N 编号（角色→商品→场景→背景）
        for rp in self.ordered_ref_paths(refs):
            url = self.resolve_ref_url(rp)
            if url:
                content.append({
                    "type": "image_url",
                    "image_url": {"url": url},
                    "role": "reference_image",
                })
        # 参考视频顺序 = 提示词 视频N 编号（运镜→动作→音效→其他）
        for rv in self.ordered_ref_videos(ref_videos):
            vurl = self.resolve_ref_video_url(rv)
            if vurl:
                content.append({
                    "type": "video_url",
                    "video_url": {"url": vurl},
                    "role": "reference_video",
                })
        return {
            "model": model_id,
            "content": content,
            "duration": duration,
            "ratio": ratio,
            "resolution": res,
            "generate_audio": True,
            "watermark": False,
        }

    # ── 参考图 URL ────────────────────────────────────────────────────
    def resolve_ref_url(self, local_path: str) -> Optional[str]:
        from generators.seedance2_generator import _to_image_url
        return _to_image_url(local_path) or None

    def resolve_ref_video_url(self, local_path: str) -> Optional[str]:
        from generators.ref_video import to_data_uri
        return to_data_uri(local_path) or None

    # ── 生成 ──────────────────────────────────────────────────────────
    async def generate(self, request: Dict):
        from generators.seedance2_generator import Seedance2VideoGenerator
        gen = Seedance2VideoGenerator()
        # 复用 generate_single_video 的签名：把 request 展开成参数
        return await gen.generate_single_video(
            prompt=request["content"][0]["text"],
            reference_image_paths=self._ref_paths_from_content(request),
            reference_videos=self._ref_videos_from_content(request),
            duration_sec=request.get("duration", 10),
            aspect_ratio=request.get("ratio", "9:16"),
            resolution=request.get("resolution", "720p"),
            model=request.get("model", ""),
        )

    @staticmethod
    def _ref_paths_from_content(request: Dict) -> List[str]:
        """从 content 里抽出 reference_image 的 url（供 generate 复用）。"""
        out = []
        for item in request.get("content", []):
            if item.get("type") == "image_url" and item.get("role") == "reference_image":
                out.append(item["image_url"]["url"])
        return out

    @staticmethod
    def _ref_videos_from_content(request: Dict) -> List[str]:
        out = []
        for item in request.get("content", []):
            if item.get("type") == "video_url" and item.get("role") == "reference_video":
                out.append(item["video_url"]["url"])
        return out
