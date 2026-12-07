# -*- coding: utf-8 -*-
"""模型价格展示配置。

价格来自中转《计费与倍率说明》当前租户口径，只用于客户端预估展示。
Token 模型按 5 秒、720p、无参考视频的历史样例估算；实际以中转账单为准。
"""
from __future__ import annotations

from typing import Optional

CURRENCY = "CNY"

# mode: per_second / per_request / token
# per_second.by_resolution 不存在的分辨率退回 base。
PRICES = {
    "MiniMax-H3_10": {
        "mode": "per_second",
        "base": 0.45,
        "by_resolution": {"480p": 0.45, "768p": 0.45},
    },
    "MiniMax-H3": {
        "mode": "per_second",
        "base": 0.45,
        "by_resolution": {"480p": 0.45, "768p": 0.45},
    },
    "m-minimax-h3-high": {
        "mode": "per_second",
        "base": 0.07,
        "by_resolution": {
            "480p": 0.06, "768p": 0.07, "1088p": 0.08, "1440p": 0.09,
        },
    },
    "m-seedance-2.0-m3": {
        "mode": "per_second",
        "base": 0.28,
        "by_resolution": {"480p": 0.25, "720p": 0.28, "1080p": 0.89},
    },
    "m-T1-seedance-2.5-720": {"mode": "per_request", "amount": 3.00},
    "m-T3-seedance-2.5": {"mode": "per_request", "amount": 3.80},
    "m-T3-seedance-2.5-flash": {"mode": "per_request", "amount": 3.80},
    "m-T5-seedance-2.5": {"mode": "per_request", "amount": 5.50},
    "kling-4.0": {
        "mode": "per_second",
        "base": 0.85,
        "by_resolution": {"720p": 0.85, "1080p": 1.5},
    },
    "wan3.0-video": {
        "mode": "per_second",
        "base": 0.66,
        "by_resolution": {"480p": 0.66, "720p": 0.66, "1080p": 0.66},
    },
    "wan3.0-video-prime": {
        "mode": "per_second",
        "base": 1.17,
        "by_resolution": {"480p": 1.17, "720p": 1.17, "1080p": 1.17},
    },
    "doubao-seedance-2-0-jy": {"mode": "per_second", "base": 0.73},
    "doubao-seedance-2-0-fast-jy": {"mode": "per_second", "base": 0.28},
    "doubao-seedance-2-0-mini-jy": {"mode": "per_second", "base": 0.13},
    "doubao-seedance-2-5-jy": {"mode": "per_second", "base": 1.1},
    "doubao-seedance-2-0": {
        "mode": "token",
        "price_1k": 0.03,
    },
    "doubao-seedance-2-0-aicc": {
        "mode": "token",
        "price_1k": 0.03,
    },
    "doubao-seedance-2-0-ark": {
        "mode": "token",
        "price_1k": 0.03,
    },
    "doubao-seedance-2-0-fast": {
        "mode": "token",
        "price_1k": 0.01,
        "estimate_5s": 1.78,
    },
    "doubao-seedance-2-0-fast-ark": {
        "mode": "token",
        "price_1k": 0.01,
        "estimate_5s": 1.82,
    },
    "doubao-seedance-2-0-mini": {
        "mode": "token",
        "price_1k": 0.01,
        "estimate_5s": 0.80,
    },
    "doubao-seedance-2-0-mini-ark": {
        "mode": "token",
        "price_1k": 0.01,
        "estimate_5s": 0.83,
    },
    "doubao-seedance-2-5": {
        "mode": "token",
        "price_1k": 0.05,
    },
    "doubao-seedance-2-5-ark": {
        "mode": "token",
        "price_1k": 0.05,
        "estimate_5s": 6.80,
    },
    # 预留“按次”模式，当前未启用模型时可配置。
}

_UNIT = {"per_second": "秒", "per_request": "次"}


def _fmt(value: float) -> str:
    return f"{value:.2f}".rstrip("0").rstrip(".")


def _price_at(config: dict, resolution: str) -> float:
    by_res = config.get("by_resolution") or {}
    return float(by_res.get((resolution or "").lower(), config.get("base") or 0))


def pricing_for(
    model_id: str,
    resolution: str = "",
    duration: int = 5,
) -> Optional[dict]:
    config = PRICES.get(str(model_id or "").strip())
    if not config:
        return None
    mode = config["mode"]
    if mode in _UNIT:
        amount = _price_at(config, resolution) if mode == "per_second" else float(
            config.get("amount") or 0
        )
        label = f"¥{_fmt(amount)}/{_UNIT[mode]}"
        result = {
            "mode": mode,
            "currency": CURRENCY,
            "unit": _UNIT[mode],
            "amount": amount,
            "label": label,
            "estimated": False,
        }
        if mode == "per_second":
            result["by_resolution"] = {
                key: float(value) for key, value in (config.get("by_resolution") or {}).items()
            }
            result["estimate"] = amount * max(1, int(duration or 5))
        return result

    price_1k = float(config.get("price_1k") or 0)
    estimate_5s = config.get("estimate_5s")
    if estimate_5s:
        label = f"约¥{_fmt(float(estimate_5s))}/5秒"
        estimate = float(estimate_5s) * max(1, int(duration or 5)) / 5
    else:
        label = f"¥{_fmt(price_1k)}/1K Token"
        estimate = None
    return {
        "mode": "token",
        "currency": CURRENCY,
        "unit": "Token",
        "price_1k": price_1k,
        "estimate_5s": estimate_5s,
        "estimate": estimate,
        "label": label,
        "estimated": bool(estimate_5s),
    }


def cost_from_pricing(
    pricing: dict,
    resolution: str,
    submitted_duration: int,
    total_tokens: int = 0,
    total_seconds: float = 0,
) -> float | None:
    mode = str(pricing.get("mode") or "")
    if mode == "per_second":
        amount = float(
            (pricing.get("by_resolution") or {}).get((resolution or "").lower())
            or pricing.get("amount")
            or 0
        )
        seconds = float(total_seconds or submitted_duration or 0)
        return round(amount * seconds, 4)
    if mode == "per_request":
        return round(float(pricing.get("amount") or 0), 4)
    if mode == "token":
        tokens = int(total_tokens or 0)
        if tokens:
            return round(tokens / 1000 * float(pricing.get("price_1k") or 0), 4)
        return pricing.get("estimate_5s")
    return None


def cost_from_usage(
    model_id: str,
    resolution: str,
    submitted_duration: int,
    total_tokens: int = 0,
    total_seconds: float = 0,
    base_url: str = "",
) -> float | None:
    """费用估算只使用上游缓存的租户价；没有动态价格就不估算。"""
    from model_catalog import pricing_for_model
    pricing = pricing_for_model(model_id, base_url=base_url)
    if not pricing:
        return None
    return cost_from_pricing(
        pricing,
        resolution,
        submitted_duration,
        total_tokens=total_tokens,
        total_seconds=total_seconds,
    )
