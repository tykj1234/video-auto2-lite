# -*- coding: utf-8 -*-
"""官转（New API 网关）视频生成器 Profile。

一个 kind 挂多个模型（Seedance 2.0 / 2.5、万相 3.0）——模型差异全在
``generators/fengping_models.py`` 的数据表里，新增模型不改本文件：

* 提示词：沿用 Seedance 分镜体系（``to_seedance_prompt``，图片N 编号）；
* 参考图：``ref_mode=asset``（默认）走素材库——本地图→公网图床→
  ``/v3/assets``→``asset://``，单图放 v1 ``image``、多图放 v1 ``content[]``；
  ``ref_mode=single`` 强制内联 data URI；``-jy`` 内联渠道不走素材库，
  参考图先上传图床转公网 http(s) URL 再提交（上游 base64 / asset:// 均拒绝）；
* 请求体：扁平 DTO（model/prompt/image|content/duration/width/height）；
* 模型下拉：内置 7 个；设置页 ``model_ids`` 可覆盖/一键拉取中转已启用模型。

⚠️ 万相 3.0 也先走 Seedance 分镜提示词——上游是否吃这套语法未实测，
首次出片后若效果差，再在 ``to_prompt`` 里按 ``spec_for(model)["family"]``
分流自然语言版本。
"""
from __future__ import annotations

import logging
from typing import Dict, List, Optional

from .base import VideoGeneratorProfile
from .seedance2_profile import Seedance2Profile
from generators.fengping_models import (
    DEFAULT_MODEL, REF_IMAGE_CAP, spec_for, ui_models,
)

logger = logging.getLogger("fengping_profile")


class FengpingProfile(Seedance2Profile):
    """官转渠道（多模型）。

    继承 Seedance2Profile 只为复用 ``to_prompt`` 的分镜格式；请求构造、
    参考图解析、生成调用全部按本网关协议覆盖。
    """

    kind = "fengping"
    label = "官转生成"

    supports_ref_images = True
    # 参考视频（2026-11-22 中转白名单放开，2026-11-23 扩至 6 模型）：生成器按模型二次校验
    # （fengping_generator 经 generators/ref_video.py 策略模块），非白名单模型提交会显式报错
    supports_ref_videos = True
    ref_video_cap = 5             # 风平官方：参考视频 ≤5 个（2026-11-23 校准/调研确认）
    min_duration = 5
    max_duration = 30             # Seedance 2.5 文档上限 30s；其它模型按 models[].durations 收窄
    aspect_ratios = ["9:16", "16:9", "1:1"]
    resolutions = ["720p"]

    ref_image_cap = REF_IMAGE_CAP
    duration_steps = [5, 10, 15, 30]
    eta_minutes = 15
    ref_image_hint = (
        "参考图上限按模型：Seedance / 内联渠道 9 张，Kling 4.0 / 万相 10 张，MiniMax H3 9 张。"
        "非内联渠道走素材库（本地图 → /v3/assets → asset://）；"
        "内联渠道不走素材库：需要有桶配置（设置 → 图床 配置 COS/TOS）才能选参考图；"
        "不选参考图可直接生成。"
    )

    @property
    def models(self) -> List[Dict]:
        """使用客户端保存的模型，并合并上游 /v1/models 的动态价格。"""
        from relay_config import get_model_ids
        from model_catalog import models_for_active
        return ui_models(get_model_ids(), models_for_active())

    def ref_cap_for(self, model: str = "") -> int:
        """按模型取参考图上限；模型不在当前下拉（model_ids 覆盖）时用内置表兜底。

        `models` 可能只包含用户同步的 6 个模型，而调用方仍可能按内置模型 id
        询问上限（例如测试/旧任务续跑），不能因此错误回落到 1 张。
        """
        m = (model or "").strip()
        for item in self.models:
            if str(item.get("value", "")).strip() == m:
                cap = item.get("ref_image_cap")
                if cap:
                    return int(cap)
        from generators.fengping_models import REF_IMAGE_CAP, spec_for
        spec = spec_for(m)
        return int(spec.get("ref_image_cap") or REF_IMAGE_CAP)

    def model_supports_ref_video(self, model: str = "") -> bool:
        """参考视频仅中转已放开的 4 个模型（白名单唯一事实源 = ref_video 模块）。

        其他模型（含 doubao-seedance-2-0-mini / 2-5 / fast 等 token 系）提交参考
        视频会 503/400；前端据此禁用入口，不让用户白等。
        """
        from generators.ref_video import FENGPING_REF_VIDEO_MODELS
        m = str(model or "").strip()
        if not m and self.models:
            m = str(self.models[0].get("value") or "").strip()
        return bool(m and m in FENGPING_REF_VIDEO_MODELS)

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
        model: Optional[str] = None,
    ) -> str:
        """复用 Seedance 分镜，参考图上限按模型能力截断。

        提示词里的「图片N」编号必须与真正发给网关的图片一致。素材库模式下
        Seedance 家族最多 9 张；-jy 内联渠道同样 9 张；single 模式只有 1 张。调用方
        （wb_video）会把当前 model 传进来，取 ``ref_cap_for(model)``。
        """
        cap = self.ref_cap_for(model) or REF_IMAGE_CAP
        try:
            from generators.fengping_generator import _ref_mode
            if _ref_mode() == "single":
                cap = min(cap, REF_IMAGE_CAP)
        except Exception:
            pass
        refs = self.order_ref_images(ref_images or [])
        if len(refs) > cap:
            logger.warning(
                "[官转] 参考图 %d 张超过模型 %s 上限 %d，提示词/请求只保留前 %d 张",
                len(refs), model or "?", cap, cap,
            )
            refs = refs[:cap]
        return super().to_prompt(
            script=script,
            aspect=aspect,
            ref_images=refs or None,
            # 2026-12-01：参考视频也要进提示词注入「参考 <视频N> 中的运镜/动作/风格，生成」——
            # 否则前端选的角色标签（运镜/动作/风格/音效）完全无效，模型自行取舍。
            # content[] 里 _video_items 单独成组、编号从 1 起，与 ref_inject 的 enumerate 对齐。
            ref_videos=ref_videos or None,
            voice=voice,
            duration=duration,
            extra_prompt=extra_prompt,
            shot_format=shot_format,
        )

    # ── 请求体 ────────────────────────────────────────────────────────
    def build_request(
        self,
        prompt: str,
        duration: int = 10,
        aspect: str = "9:16",
        resolution: str = "720p",
        refs: Optional[Dict[str, List]] = None,
        ref_videos: Optional[Dict[str, List]] = None,
        model: str = "",
    ) -> Dict:
        from generators.fengping_generator import (
            _clamp_resolution, _size_for, _to_image_url,
        )
        model_id = (model or "").strip() or DEFAULT_MODEL
        _spec = spec_for(model_id)
        _allowed = _spec.get("resolutions") or ["720p"]
        _res = _clamp_resolution(resolution, _allowed)
        w, h = _size_for(aspect, _res)
        body: Dict = {
            "model": model_id,
            "prompt": prompt or "",
            "duration": int(duration or 5),
            "width": w,
            "height": h,
            "n": 1,
            # 供 FengpingProfile.generate 还原分辨率（否则它会硬编码 720p，
            # Kling 1080p 会被降级）。
            "resolution": _res,
        }
        cap = int(_spec.get("ref_image_cap") or REF_IMAGE_CAP)
        try:
            from generators.fengping_generator import _ref_mode
            if _ref_mode() == "single":
                cap = min(cap, REF_IMAGE_CAP)
        except Exception:
            pass
        paths = self.ordered_ref_paths(refs)[:cap]
        urls = [u for u in (_to_image_url(p) for p in paths) if u]
        if len(urls) == 1:
            body["image"] = urls[0]
        elif len(urls) > 1:
            # 多图：v1 content[]；Generator 的 asset 模式会逐张转 asset://。
            body["content"] = [
                {"type": "image_url", "image_url": {"url": u}} for u in urls
            ]
        return body

    # ── 参考图 URL ────────────────────────────────────────────────────
    def resolve_ref_url(self, local_path: str) -> Optional[str]:
        from generators.fengping_generator import _to_image_url
        return _to_image_url(local_path) or None

    # ── 生成（供 pipeline 直接调用；SimpleAdapter 走 generate_single_video）──
    async def generate(self, request: Dict):
        from generators.fengping_generator import FengpingVideoGenerator
        gen = FengpingVideoGenerator()
        refs = []
        if request.get("image"):
            refs.append(request["image"])
        for item in (request.get("content") or []):
            if not isinstance(item, dict):
                continue
            iu = item.get("image_url")
            if isinstance(iu, dict):
                iu = iu.get("url")
            if iu:
                refs.append(iu)
        w = int(request.get("width") or 0)
        h = int(request.get("height") or 0)
        aspect = "9:16"
        if w and h:
            if w > h:
                aspect = "16:9"
            elif w == h:
                aspect = "1:1"
        return await gen.generate_single_video(
            prompt=request.get("prompt", ""),
            reference_image_paths=refs,
            width=w or None,
            height=h or None,
            duration_sec=request.get("duration", 5),
            aspect_ratio=aspect,
            # 用 build_request 写入的分辨率；没有则 720p（Generator 还会按模型白名单再校验）
            resolution=request.get("resolution") or "720p",
            model=request.get("model", ""),
        )
