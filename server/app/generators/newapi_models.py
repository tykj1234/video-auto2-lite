# -*- coding: utf-8 -*-
"""中转（New API 视频网关）模型表 —— 纯数据，不依赖运行时模块。

Profile 与 Generator 共用这一张表：新增/调整模型只改这里，前端下拉、
参考图上限、请求参数都会跟着变。

模型 id 以网关公开 ``GET /api/pricing`` 的 ``model_name`` 为准（2026-11-12 实拉）：
  - doubao-seedance-2-0 / -mini / -2-5：字节 Seedance 中转渠道；
  - wan3.0-video / -prime：阿里万相 3.0；
  - ``-jy`` 后缀：剪映渠道（参考图只接受 upload-url 返回的公网地址）。

``ref_image_cap`` 是单个模型的参考图上限：Seedance 家族 9 张，万相/可灵按实测上限；
所有模型统一走 ``/v1/files/upload-url``，不再使用素材库 ``asset://``。

``durations`` / ``resolutions`` 是按同家族官方档位给的保守值；真实出片后按网关
报错/结果回改（见 docs/plans/2026-11-13_中转API切换与素材库决策.md）。
"""
from __future__ import annotations

import re
from typing import Dict, List, Optional

# 单图模式上限 1 张；多图模式按模型上限，Seedance 家族官方上限 9 张。
REF_IMAGE_CAP = 1
MULTI_REF_IMAGE_CAP = 9
# 提示词字符上限兜底：与网关 v1.4.262 的视频模型默认值一致。
DEFAULT_PROMPT_MAX_CHARS = 30000

# 参数风格：2026-11-19 起全量切 ark_content（/v2 文档格式）。
# 中转站《参考图不生效-根因与修复指引》实测：/v1 扁平 DTO（prompt+width/height/image）
# 是未文档化旧路径——受理/计费/prompt 正常但**参考图被静默丢弃**；/v2 原生 content[]
# （text @图片N + image_url role="reference_image" + ratio/resolution）参考图实测生效。
# 旧 flat 形态代码保留在 newapi_generator（param_style="newapi_flat" 可回退）。
DEFAULT_PARAM_STYLE = "ark_content"

MODEL_SPECS: Dict[str, Dict] = {
    # 2026-11-13 用户采纳的 9 个模型（硬编码，不再动态拉取）。
    # 参考图统一走 upload-url；Seedance 家族 9 张，其余按实测上限逐步放开。
    "MiniMax-H3_10": {
        # 用户已在中转启用；与 MiniMax-H3 同能力，只保留这一个 H3 条目。
        "label": "MiniMax H3（10 渠道）",
        # 源站价格表：480P / 768P / 2K（无 720P）；按用户要求放 480P/768P，
        # 默认 768P（列表第一项），2K 暂不开放。
        "durations": [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        "resolutions": ["768p", "480p"],
        "family": "minimax",
        "ref_image_cap": 9,
    },
    "doubao-seedance-2-0-aicc": {
        "label": "Seedance 2.0（AICC）",
        "durations": list(range(4, 16)),
        "resolutions": ["720p", "1080p"],
        "family": "seedance",
        "ref_image_cap": MULTI_REF_IMAGE_CAP,
    },
    "doubao-seedance-2-0-fast": {
        "label": "Seedance 2.0 Fast",
        "durations": list(range(4, 16)),
        "resolutions": ["720p", "1080p"],
        "family": "seedance",
        "ref_image_cap": MULTI_REF_IMAGE_CAP,
    },
    "doubao-seedance-2-0-mini": {
        "label": "Seedance 2.0 Mini",
        "durations": list(range(4, 16)),
        "resolutions": ["720p", "1080p"],
        "family": "seedance",
        "ref_image_cap": MULTI_REF_IMAGE_CAP,
    },
    "doubao-seedance-2-5": {
        "label": "Seedance 2.5",
        # 上游确认：Seedance 2.5 为 4–30 秒连续整数。
        "durations": list(range(4, 31)),
        "resolutions": ["720p", "1080p"],
        "family": "seedance",
        "ref_image_cap": MULTI_REF_IMAGE_CAP,
    },
    "doubao-seedance-2-0-mini-jy": {
        # 剪映渠道：参考图只接受 upload-url 返回的公网 URL，不走内联/素材库。
        "label": "Seedance 2.0 Mini（内联渠道）",
        "durations": list(range(4, 16)),
        "resolutions": ["720p", "1080p"],
        "family": "seedance",
        "ref_image_cap": 9,
    },
    "doubao-seedance-2-5-jy": {
        # 剪映渠道同 mini-jy：参考图走 upload-url 公网 URL。
        "label": "Seedance 2.5（内联渠道）",
        "durations": list(range(4, 31)),
        "resolutions": ["720p", "1080p"],
        "family": "seedance",
        "ref_image_cap": 9,
    },
    "kling-4.0": {
        "label": "可灵 4.0",
        # 源站定价表：720p ¥1/s、1080p ¥1.5/s；文档时长 3–30s（默认 5）。
        "durations": [5, 10, 15, 20, 25, 30],
        "resolutions": ["720p", "1080p"],
        "family": "kling",
        "ref_image_cap": 10,
    },
    "wan3.0-video": {
        "label": "万相 3.0",
        # 源站价格表：480P / 720P / 1080P
        "durations": [5, 10],
        "resolutions": ["480p", "720p", "1080p"],
        "family": "wan",
        "ref_image_cap": 10,
    },
    "wan3.0-video-prime": {
        "label": "万相 3.0 Prime",
        # 源站价格表：480P / 720P / 1080P
        "durations": [5, 10],
        "resolutions": ["480p", "720p", "1080p"],
        "family": "wan",
        "ref_image_cap": 10,
    },
    "yx-wan-3.0": {
        # YuxiBox 模型卡：480p 4–20 秒，720p 仅 4–10 秒。
        "label": "yx-wan-3.0",
        "durations": list(range(4, 21)),
        "resolutions": ["480p", "720p"],
        "duration_by_resolution": {
            "480p": list(range(4, 21)),
            "720p": list(range(4, 11)),
        },
        "aspect_ratios": ["9:16", "16:9", "4:3", "3:4", "1:1"],
        "family": "yuxi",
        "ref_image_cap": 10,
        "param_style": "yuxi_flat",
        "submit_path": "/v1/video/generations",
    },
}

# 默认用 H3（10 渠道）：用户采纳列表的第一项；中转已启用，按秒计费。
DEFAULT_MODEL = "MiniMax-H3_10"

# 参考音频能力完全由中转 capabilities.ref_audio_cap 决定（见 ref_audio.py）。

# 图片/素材模型的标记：这些不能进视频链路（网关 /v1/models 里混着
# seedream、image-*、*Asset，设置页模型覆盖也可能手滑填进来）。
_IMAGE_OR_ASSET_MARKERS = (
    "seedream", "seededit", "image-", "image_", "asset",
)


def is_video_model(model_id: str) -> bool:
    """模型 id 是否可用于视频生成（排除图片/素材模型）。"""
    low = (model_id or "").strip().lower()
    if not low:
        return False
    return not any(m in low for m in _IMAGE_OR_ASSET_MARKERS)


# 上游服务商家族（设置页「获取模型列表」按它分组/筛选）。
# 中转网关 ``/v1/models`` 的 owned_by 统一是 api-relay，无法据此区分上游，
# 只能按模型 id 归类；未知视频模型落到 other，仍可在「全部视频模型」里选。
FAMILY_LABELS: Dict[str, str] = {
    "seedance": "Seedance（豆包）",
    "minimax": "MiniMax",
    "kling": "可灵 Kling",
    "wan": "万相 Wan",
    "other": "其他视频模型",
}


def model_family(model_id: str) -> str:
    """按模型 id 归到上游服务商家族；未知返回 ``other``。

    仅用于设置页展示/筛选，不参与生成路由。
    """
    low = (model_id or "").strip().lower()
    if not low:
        return "other"
    if "seedance" in low:
        return "seedance"
    if low.startswith("minimax") or "minimax-h3" in low or low == "h3" or low.startswith("h3-"):
        return "minimax"
    if low.startswith("kling") or "-kling" in low or "_kling" in low:
        return "kling"
    if low.startswith("wan") or "wan3" in low or "wan-3" in low or "wan_3" in low:
        return "wan"
    # happywan（万相视频渠道，id 形如 m-happywan-m3）同上游万相家族。
    if "happywan" in low:
        return "wan"
    return "other"


def is_gateway_video_model(
    model_id: str,
    owned_by: str = "",
    *,
    include_channels: bool = False,
    capabilities: Optional[dict] = None,
) -> bool:
    """中转 ``/v1/models`` 全量目录里筛视频模型（设置页「获取模型列表」用）。

    与 :func:`is_video_model` 的区别：网关目录混着 LLM / 生图，不能只看
    “不是图片就放行”，必须 id 命中已知视频家族，或 owned_by 明确是视频渠道。

    ``include_channels=False`` 时排除 ``_10`` / ``_self`` 这类内部渠道后缀
    （旧「测试连接」的展示口径）；获取模型列表时传 True，否则会漏掉
    ``MiniMax-H3_10`` 这种当前默认模型。
    """
    oid = (model_id or "").strip().lower()
    owner = (owned_by or "").strip().lower()
    if not oid:
        return False
    if "asset" in oid or "asset" in owner:
        return False
    caps = capabilities if isinstance(capabilities, dict) else {}
    endpoint_types = caps.get("endpoint_types") or []
    # 上游用 openai-video / xxx-video 这类后缀标注视频端点，不能只认精确的 "video"。
    if any(str(item).strip().lower().endswith("video") for item in endpoint_types):
        return True
    if not include_channels and re.search(r"_(?:\d+|self(?:-vip)?)$", oid):
        return False
    if model_family(oid) in ("seedance", "minimax", "kling", "wan"):
        return True
    if "video" in oid:
        return True
    return "video" in owner or owner in ("ali", "minimax-h3", "tencentvideo")


def spec_for(model_id: str) -> Dict:
    """按模型 id 取能力；未知 id 按名字前缀归到最近家族，再退通用档。

    设置页允许用 ``model_ids`` 覆盖模型列表（换自己的中转站时 id 可能不同）。
    覆盖项没有内置能力表，靠这里做前缀启发式，保证下拉仍可联动时长/分辨率。

    参考图上限规则：
    - ``-jy`` 后缀 = 剪映内联渠道，保守按 1 张；
    - 其余 Seedance / 万相等渠道按各自 ``ref_image_cap``，Seedance 家族 9 张。
    """
    m = (model_id or "").strip()
    if m in MODEL_SPECS:
        spec = dict(MODEL_SPECS[m])
        spec.setdefault("param_style", DEFAULT_PARAM_STYLE)
        spec.setdefault("ref_image_cap", REF_IMAGE_CAP)
        return spec
    low = m.lower()
    is_jy = low.endswith("-jy") or low.endswith("_jy") or "-jy-" in low
    if low.startswith("yx-"):
        # YuxiBox Channel 2：/v1/video/generations 扁平 DTO，字段与 m-* 不同。
        # 必须先判：yx-wan-3.0 这类名字带 wan-3，会被万相分支抢先匹配成 /v2 协议。
        # 分辨率兜底按 720p：上游未给 capabilities.resolutions / pricing.by_resolution 时
        # （例如 yx-seedance-2.5-flash-w）实际只按 720p 出片，兜底 1080p 会被上游拒绝。
        base = {
            "durations": list(range(4, 13)),
            "resolutions": ["720p"],
            "aspect_ratios": ["9:16", "16:9", "4:3", "3:4", "1:1"],
            "family": "yuxi",
            "ref_image_cap": 10,
            "param_style": "yuxi_flat",
            "submit_path": "/v1/video/generations",
        }
    elif "seedance" in low and ("2-5" in low or "2.5" in low):
        base = dict(MODEL_SPECS["doubao-seedance-2-5"])
    elif "seedance" in low:
        # 2.0 家族的通用兜底（mini/fast/aicc/ark 能力一致）
        base = dict(MODEL_SPECS["doubao-seedance-2-0-mini"])
    elif (low.startswith("minimax") or "minimax-h3" in low
          or low == "h3" or low.startswith("h3-")):
        # H3 / H3_10 / 未来 H3-xxx：能力同源，避免未知变体掉进 generic 档
        base = dict(MODEL_SPECS["MiniMax-H3_10"])
    elif low.startswith("kling") or "-kling" in low or "_kling" in low:
        base = dict(MODEL_SPECS["kling-4.0"])
    elif low.startswith("wan") or "wan3" in low or "wan-3" in low or "happywan" in low:
        base = dict(MODEL_SPECS["wan3.0-video"])
    else:
        base = {
            "durations": [5, 10],
            "resolutions": ["720p"],
            "family": "generic",
        }
    base["label"] = m or DEFAULT_MODEL
    base.setdefault("param_style", DEFAULT_PARAM_STYLE)
    base.setdefault("submit_path", "/v2/video/generations")
    if low.startswith("m-"):
        # 上游渠道 / new-api 渠道只提供 /v1/video/generations 扁平接口。
        base["param_style"] = "newapi_flat"
        base["submit_path"] = "/v1/video/generations"
    if is_jy:
        # 剪映内联渠道：参考图只接受公网 URL，未知模型保守按 1 张。
        base["ref_image_cap"] = REF_IMAGE_CAP
        base["label"] = f"{m}（内联渠道）"
    else:
        # 与内置 Seedance/万相/可灵一致；避免自定义模型 ID 后参考图只剩 1 张。
        base.setdefault("ref_image_cap", MULTI_REF_IMAGE_CAP)
    return base


# 同档别名（与中转目录/客户端一致）：目录把 768p 归一为 720p 展示，合并时按同档去重。
_RESOLUTION_TWINS = {
    "720p": "768p", "768p": "720p",
    "1080p": "1088p", "1088p": "1080p",
    "1440p": "2k", "2k": "1440p",
    "2160p": "4k", "4k": "2160p",
}
_RESOLUTION_RANK = {
    "480p": 1, "512p": 2, "608p": 3, "720p": 4, "768p": 5,
    "1080p": 6, "1088p": 7, "1440p": 8, "2k": 9, "2160p": 10, "4k": 11,
}


def _resolution_twin(value: str) -> str:
    return _RESOLUTION_TWINS.get(str(value or "").strip().lower(), "")


def sort_resolutions(values: List[str]) -> List[str]:
    return sorted(values, key=lambda item: (_RESOLUTION_RANK.get(item, 99), item))


def merge_resolutions(primary: List[str], extra: List[str]) -> List[str]:
    """合并 pricing 与 capabilities 分辨率：pricing 优先，同档别名去重，按清晰度升序。"""
    out: List[str] = []

    def add(raw: str) -> None:
        value = str(raw or "").strip().lower()
        if not value or value in out:
            return
        twin = _resolution_twin(value)
        if twin and twin in out:
            return
        out.append(value)

    for item in primary or []:
        add(item)
    for item in extra or []:
        add(item)
    return sort_resolutions(out)


def ui_models(model_ids: List[str] = None, catalog: Optional[Dict[str, dict]] = None) -> List[Dict]:
    """生成前端 ``models[]`` 项（与 VideoGeneratorProfile.describe() 同形）。

    优先使用上游 /v1/models 返回的动态价格、显示名和能力；没有动态数据时回退
    本地 MODEL_SPECS / PRICES。参考视频入口严格按 capabilities.ref_video_cap 判断。
    """
    ids = [str(x).strip() for x in (model_ids or []) if str(x).strip()]
    ids = [x for x in ids if is_video_model(x)]
    if not ids:
        return []
    catalog = catalog or {}
    out: List[Dict] = []
    for mid in ids:
        spec = spec_for(mid)
        dynamic = catalog.get(mid) or {}
        dynamic_caps = dynamic.get("capabilities") if isinstance(dynamic.get("capabilities"), dict) else {}
        dynamic_pricing = dynamic.get("pricing")
        pricing_resolutions = (
            list(dynamic_pricing.get("by_resolution") or {})
            if isinstance(dynamic_pricing, dict)
            else []
        )
        # 取 pricing.by_resolution（真实有价档位）与 capabilities.resolutions 的并集：
        # - H3 的 caps 常只写 480p，但 pricing 有 480/768/1088/1440 四档，缺一不可；
        # - 有的模型 pricing 只列部分档，caps 才是全量，也不能丢。
        # pricing 档位排在前面（更接近真实可售顺序），caps 的额外档位补在后面。
        cap_resolutions = [
            str(value).strip().lower()
            for value in (dynamic_caps.get("resolutions") or [])
            if str(value).strip()
        ]
        resolutions = merge_resolutions(pricing_resolutions, cap_resolutions)
        if not resolutions:
            resolutions = sort_resolutions([
                str(value).strip().lower()
                for value in (spec.get("resolutions") or ["720p"])
                if str(value).strip()
            ])
        try:
            duration_min = int(dynamic_caps.get("duration_min") or 0)
            duration_max = int(dynamic_caps.get("duration_max") or 0)
        except (TypeError, ValueError):
            duration_min = duration_max = 0
        if duration_min and duration_max and duration_max >= duration_min:
            durations = list(range(duration_min, duration_max + 1))
        else:
            durations = list(dynamic_caps.get("durations") or spec.get("durations") or [5, 10])
        try:
            from model_catalog import duration_map_for_ui
            duration_by_resolution = duration_map_for_ui(mid, resolutions, dynamic_caps)
        except Exception:
            duration_by_resolution = {}
        # 严格按中转动态能力：ref_video_cap 存在且 >0 才支持参考视频。
        # 中转 v1.4.198 白名单模型返回 5，未放开模型不返回该字段。
        dynamic_video_cap = dynamic_caps.get("ref_video_cap")
        try:
            video_cap_value = max(0, int(dynamic_video_cap)) if dynamic_video_cap is not None else 0
        except (TypeError, ValueError):
            video_cap_value = 0
        supports_video = video_cap_value > 0
        dynamic_audio_cap = dynamic_caps.get("ref_audio_cap")
        try:
            audio_cap_value = max(0, int(dynamic_audio_cap)) if dynamic_audio_cap is not None else 0
        except (TypeError, ValueError):
            audio_cap_value = 0
        # 与 ref_audio.py 同口径：audio==true 或 ref_audio_cap>0 任一成立即支持；
        # 只有布尔没给数量时不伪造上限，前端显示「支持参考音频」。
        audio_flag = dynamic_caps.get("audio")
        flag_on = audio_flag is True or str(audio_flag).strip().lower() in ("1", "true", "yes")
        supports_audio = audio_cap_value > 0 or flag_on
        # 参考图上限同样优先用中转动态能力（上游实际数字，如 30/10/9），缺字段才回退
        # 本地 spec；否则客户端会一直显示 spec 的固定值，和上游对不上。
        dynamic_image_cap = dynamic_caps.get("ref_image_cap")
        try:
            image_cap_value = max(0, int(dynamic_image_cap)) if dynamic_image_cap is not None else 0
        except (TypeError, ValueError):
            image_cap_value = 0
        if image_cap_value <= 0:
            image_cap_value = int(spec.get("ref_image_cap") or REF_IMAGE_CAP)
        # 提示词字符上限：中转 v1.4.262 起 /v1/models 返回 prompt_max_chars
        # （视频模型缺失时兜底 ≥30000），前端字数计数直接用它。
        dynamic_prompt_cap = dynamic_caps.get("prompt_max_chars")
        try:
            prompt_cap_value = max(0, int(dynamic_prompt_cap)) if dynamic_prompt_cap is not None else 0
        except (TypeError, ValueError):
            prompt_cap_value = 0
        if prompt_cap_value <= 0:
            prompt_cap_value = DEFAULT_PROMPT_MAX_CHARS
        out.append({
            "value": mid,
            "label": str(dynamic.get("display_name") or spec.get("label") or mid),
            "durations": durations,
            "duration_by_resolution": duration_by_resolution,
            "resolutions": resolutions,
            "ref_image_cap": image_cap_value,
            "supports_ref_video": supports_video,
            "ref_video_cap": video_cap_value,
            "supports_ref_audio": supports_audio,
            "ref_audio_cap": audio_cap_value,
            "prompt_max_chars": prompt_cap_value,
            "aspect_ratios": list(
                dynamic_caps.get("aspect_ratios") or spec.get("aspect_ratios") or []
            ),
            "official_model": dynamic.get("official_model") or "",
            "official_tier": dynamic.get("official_tier") or "",
            "official": bool(dynamic.get("official")),
            "recommended": bool(dynamic.get("recommended")),
            "recommend_rank": dynamic.get("recommend_rank"),
            "category": dynamic.get("category") or "",
            "price_source": dynamic.get("price_source") or "",
            "video_api_style": dynamic.get("video_api_style") or "",
            "submit_path": dynamic.get("submit_path") or "",
            "tags": list(dynamic.get("tags") or []),
            "pricing": dynamic_pricing if isinstance(dynamic_pricing, dict) else None,
            "status": dynamic.get("status") or "",
            "stats": dynamic.get("stats") if isinstance(dynamic.get("stats"), dict) else None,
        })
    return out
