#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""视频生成器 Profile 抽象基类 —— 生成器注册表 + 策略模式核心。

每个视频生成器（AGNES / Seedance 2.0 / 未来 Kling / Wan / Veo...）实现为一个
``VideoGeneratorProfile``，把该模型全部差异封装进统一接口：

* 提示词转换（``to_prompt``）
* 参考图/参考视频构造（``build_refs``）
* API 请求体（``build_request``）
* 本地参考图 URL 解析（``resolve_ref_url``）
* 元信息（``kind`` / ``label`` / 支持能力 / 时长 / 画幅）

业务层（wb_video.py / wb_api.py / 前端）只依赖 ``VideoGeneratorRegistry``，
新增模型 = 新建 Profile + 注册一行，无需改动业务代码。
"""

from __future__ import annotations

import abc
from typing import Any, Dict, List, Optional

# 中文 category → 英文 key 的唯一事实源（2026-11-28 收敛到 ref_meta）
from ref_meta import CN2CATEGORY


class VideoGeneratorProfile(abc.ABC):
    """一个视频生成器的完整画像。"""

    # ── 元信息（子类覆盖）─────────────────────────────────────────────
    kind: str = ""                      # 注册 key："agnes" / "seedance2" / ...
    label: str = ""                     # 前端下拉显示名
    supports_ref_images: bool = False   # 是否支持参考图
    supports_ref_videos: bool = False   # 是否支持参考视频
    ref_video_cap: int = 3              # 参考视频个数上限（渠道口径：官方 Seedance ≤3；NEWAPI ≤5）
    min_duration: int = 1               # 时长下限（秒）
    max_duration: int = 15              # 时长上限（秒）
    aspect_ratios: List[str] = ["9:16", "16:9", "1:1", "3:4", "4:3"]
    resolutions: List[str] = ["480p", "720p", "1080p"]
    default_voice: str = ""              # 空 = 不写死音色，由提示词 LLM 看参考图主体性别判断

    # ── 前端下拉/提示用元信息（子类覆盖；空值由前端按能力推导）──────────
    # 新增模型只改 Profile，前端不再维护任何模型清单/上限/耗时表。
    # models 项可带 "ref_image_cap"：同一生成器下不同模型上限不同时（如释界
    # 30/9/9）按模型细分；不带的回落到 Profile 级 ref_image_cap。
    models: List[Dict[str, Any]] = []    # [{"value", "label", "ref_image_cap"?, ...}]
    ref_image_cap: int = 0               # 参考图总量上限（不分类别）；0=未声明
    duration_steps: List[int] = []       # 前端时长档位；空=按 min/max 自动生成
    eta_minutes: int = 0                 # 预计耗时（分钟）；0=前端用默认值
    ref_image_hint: str = ""             # 参考图上限说明（前端提示文案）

    def ref_cap_for(self, model: str = "") -> int:
        """按 (生成器, 模型) 取参考图上限——数量约束的唯一事实源。

        为什么需要：同一 Profile 下不同模型上限可能不同（释界模型 1 收 30 张，
        模型 2/3 只收 9 张）。只按 kind 取会让模型 3 按 30 张放行，付费任务
        提交后才被供应商拒绝——用户白等且已扣费。

        参数：
          model：模型 ID（与 models[].value 对应）。空/未知 → 回落 Profile 级。
        """
        m = str(model or "").strip()
        if m:
            for item in self.models:
                if str(item.get("value", "")).strip() == m:
                    cap = item.get("ref_image_cap")
                    if cap:
                        return int(cap)
        return int(self.ref_image_cap or 0)

    def model_supports_ref_video(self, model: str = "") -> bool:
        """该模型是否支持参考视频——前端按模型禁用选择器的唯一事实源。

        默认跟 Profile 级；渠道内分模型时子类覆盖：
          - newapi：仅中转已放开的 4 个模型（见 ref_video.NEWAPI_REF_VIDEO_MODELS）
          - shijie：仅 seedance2.5-stable
        不覆盖的（seedance2/minimax）沿用 Profile 级 supports_ref_videos。
        """
        return bool(self.supports_ref_videos)

    # ── 参考图分类 key（统一字典 key → 中文名）─────────────────────────
    REF_CATEGORIES: Dict[str, str] = {
        "character": "角色图",
        "ai_portrait": "AI形象图",
        "product": "商品图",
        "scene": "场景图",
        "background": "背景图",
    }

    # ── 抽象接口 ──────────────────────────────────────────────────────

    @abc.abstractmethod
    def to_prompt(
        self,
        script: str,
        aspect: str = "9:16",
        ref_images: Optional[List[Dict]] = None,
        ref_videos: Optional[List[Dict]] = None,
        voice: Optional[str] = None,
        duration: Optional[int] = None,
        extra_prompt: Optional[str] = None,
    ) -> str:
        """把分镜脚本/文案转成该模型专用提示词。

        ref_images/ref_videos 为 ``[{"category": "character", "path": "/x.jpg"}]``。
        必须与 ``build_refs`` 里的图片/视频顺序严格一致（提示词 图片N/视频N 编号）。
        """
        raise NotImplementedError

    @abc.abstractmethod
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
        """构造该模型 API 请求体。

        refs 为 ``{"character": [...], "scene": [...]}``（分类 key → 本地路径列表）。
        返回的 dict 即最终 POST 的 JSON body。
        """
        raise NotImplementedError

    @abc.abstractmethod
    async def generate(self, request: Dict) -> "object":
        """调用该模型 API 生成视频，返回可 ``.save(path)`` 的输出对象。

        request 由 ``build_request`` 产出。具体返回类型由各模型定义
        （一般复用 ``interfaces.video_output.VideoOutput``）。
        """
        raise NotImplementedError

    @abc.abstractmethod
    def resolve_ref_url(self, local_path: str) -> Optional[str]:
        """本地参考图路径 → 该模型可用的 URL（公网 / data-URL）。

        解析失败返回 None（该图被跳过）。
        """
        raise NotImplementedError

    # ── 参考图路径规整（子类可复用）────────────────────────────────────

    # 全链路统一固定类别序：L1「图片N」绑定、L2 提示词明细编号、L3 keyframes
    # 上传顺序三处必须严格同构（错位 = 图与文对不上号）。
    # 与 generation_backend._all_refs 的顺序一致；未知类别追加尾部。
    #
    # ⚠️ last_frame（上一段成片尾帧，续接用）必须留在**队尾**：插到中间会让
    # 现有所有参考图的 图片N 编号整体位移，提示词说的「图片1」与实际上传的
    # 第 1 张图错位——这类错位不报错、不告警，只在成片里体现（主体被静默换人）。
    REF_IMAGE_ORDER = ("character", "ai_portrait", "product", "scene", "background", "last_frame")

    # 中文 category → 英文 internal key。前端 collectRefImages 下发中文，
    # 而本类所有排序/编号都按英文 REF_IMAGE_ORDER 做；不归一的话中文类别全部
    # 落到"未知"档（rank=尾部），多张图之间的相对顺序只能听天由命。
    # 这里的映射与 agnes_prompt._normalize_ref_categories 保持一致口径。
    CATEGORY_CN2EN = CN2CATEGORY  # 唯一事实源 ref_meta.CN2CATEGORY

    @classmethod
    def has_input_order(cls, items) -> bool:
        """参考图是否已带全局输入序号 ``_order``（新版「所见即图N」契约）。

        前端在「参考图总览」里给每张图打上一个从 1 开始的序号，三条链路
        （总览显示 / 生成提示词 / 生成视频）都带上它。后端只要看到 ``_order``
        就按输入序编号，category 退化为纯语义标签（主体判定/以图为准）。
        没有 ``_order`` 的旧调用方继续走固定类别序，保证历史行为与单测不变。
        """
        return any(
            isinstance(it, dict) and isinstance(it.get("_order"), (int, float))
            for it in (items or [])
        )

    @classmethod
    def _input_order_key(cls, pair):
        """输入序排序键：普通图按 _order，尾帧固定队尾，无序号项排普通图之后。"""
        idx, item = pair
        if not isinstance(item, dict):
            return (3, idx)  # 裸 str：最后
        cat = item.get("category")
        if cat == "last_frame":
            return (2, 0)  # 尾帧固定队尾（续接语义，插中间会让主体错位）
        o = item.get("_order")
        if isinstance(o, (int, float)):
            return (0, o)
        return (1, idx)  # 无 _order 的 dict：普通图之后、尾帧之前

    @classmethod
    def order_ref_images(cls, ref_images) -> list:
        """把参考图列表整理成「图片N」的最终顺序。

        新版（任一带 ``_order``）：按用户可见的输入序排——图1=第一张，
        category 仅作语义标签；尾帧固定队尾；无序号项排普通图之后。
        旧版（无 ``_order``）：按固定类别序排（character→…→last_frame），
        兼容历史调用与单测。
        两种模式都会先把中文 category 归一成英文 key。
        """
        if not ref_images:
            return ref_images

        normalized = []
        for item in ref_images:
            if isinstance(item, dict):
                cat = (item.get("category") or "").strip()
                en = cls.CATEGORY_CN2EN.get(cat, cat)
                if en != cat:
                    item = dict(item)
                    item["category"] = en
            normalized.append(item)

        if cls.has_input_order(normalized):
            return [it for _, it in sorted(enumerate(normalized), key=cls._input_order_key)]

        def _rank(item) -> int:
            cat = item.get("category") if isinstance(item, dict) else None
            try:
                return cls.REF_IMAGE_ORDER.index(cat)
            except (ValueError, TypeError):
                return len(cls.REF_IMAGE_ORDER)

        return sorted(normalized, key=_rank)

    def ordered_ref_paths(
        self,
        refs: Optional[Dict[str, List]] = None,
        order: Optional[List[str]] = None,
    ) -> List[str]:
        """把 refs 拍平为路径列表（顺序 = 提示词 图片N 编号）。

        新版（任一带 ``_order``）：按输入序拍平，category dict 的 key 顺序
        不再决定编号；尾帧固定队尾。
        旧版（无 ``_order``）：按固定分类序（角色→AI形象→商品→场景→背景），
        固定类之外的 key 追加尾部。兼容 refs 项为 str 或 dict。
        """
        if not refs:
            return []

        flat = [it for lst in refs.values() for it in (lst or [])]
        if self.has_input_order(flat):
            return [
                (it.get("path") if isinstance(it, dict) else it)
                for _, it in sorted(enumerate(flat), key=self._input_order_key)
            ]

        seq = list(order or self.REF_IMAGE_ORDER)
        seq += [k for k in refs if k not in seq]
        out: List[str] = []
        for key in seq:
            for it in (refs.get(key, []) or []):
                out.append(it.get("path") if isinstance(it, dict) else it)
        return out

    def ordered_ref_videos(
        self,
        ref_videos=None,
        order: Optional[List[str]] = None,
    ) -> List[str]:
        """把参考视频拍平为路径列表（默认序 运镜→动作→音效→其他）。

        接受有序 list（现行前端契约：每项 {"path","category"}）时原样保留顺序——
        顺序就是提示词 视频N 编号的唯一事实源。dict 形状（旧契约）按固定序拍平，
        并在固定序之后追加未知 key，避免 {"action": [...]} 整段丢失。
        """
        if not ref_videos:
            return []
        if isinstance(ref_videos, list):
            return [
                it.get("path") if isinstance(it, dict) else it
                for it in ref_videos
            ]
        seq = list(order or ["camera", "motion", "audio", "other"])
        seq += [k for k in ref_videos if k not in seq]
        out: List[str] = []
        for key in seq:
            for it in (ref_videos.get(key, []) or []):
                out.append(it.get("path") if isinstance(it, dict) else it)
        return out

    # ── 描述信息（供 /api/generators 返回给前端）────────────────────────

    def describe(self) -> Dict:
        return {
            "value": self.kind,
            "label": self.label,
            "ref_image_types": list(self.REF_CATEGORIES.keys()),
            "supports_ref_images": self.supports_ref_images,
            "supports_ref_videos": self.supports_ref_videos,
            "ref_video_cap": self.ref_video_cap,
            "min_duration": self.min_duration,
            "max_duration": self.max_duration,
            "aspect_ratios": self.aspect_ratios,
            "resolutions": self.resolutions,
            "default_voice": self.default_voice,
            # 前端下拉/提示数据源：新模型只需在 Profile 里声明，前端零改动。
            # supports_ref_video 按模型算（NEWAPI白名单/释界 stable），前端据此禁用参考视频入口。
            "models": [
                {**dict(m),
                 "supports_ref_video": self.model_supports_ref_video(str(m.get("value") or ""))}
                for m in self.models
            ],
            "ref_image_cap": self.ref_image_cap,
            "duration_steps": list(self.duration_steps),
            "eta_minutes": self.eta_minutes,
            "ref_image_hint": self.ref_image_hint,
        }
