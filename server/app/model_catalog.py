# -*- coding: utf-8 -*-
"""从上游 /v1/models 读取动态价格与能力，并做本地缓存。

上游 v1.4.95 起在模型对象中附带 pricing/capabilities，顶层附带 catalog。
缓存键使用 base_url + API Key 摘要，避免不同供应商/租户串价。
缓存过期后继续使用旧值，后台刷新失败不影响生成。
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import threading
import time
from pathlib import Path
from typing import Optional

from config import settings

logger = logging.getLogger("video2.model_catalog")

CACHE_TTL_SECONDS = 30 * 60
# 网关 v1.4.262 起视频模型缺失 prompt_max_chars 时按 30000 兜底。
DEFAULT_PROMPT_MAX_CHARS = 30000
_CACHE_FILE = settings.data_dir / "model_catalog_cache.json"
_LOCK = threading.RLock()
_cache: dict = {}

try:
    _STATE_FILE_MODE = 0o600
except Exception:  # pragma: no cover
    _STATE_FILE_MODE = 0o600


def _cache_key(base_url: str, api_key: str) -> str:
    raw = f"{str(base_url or '').rstrip('/')}\n{str(api_key or '').strip()}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:20]


def load_catalog_cache() -> None:
    global _cache
    if not _CACHE_FILE.is_file():
        return
    try:
        data = json.loads(_CACHE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    if isinstance(data, dict):
        _cache = data


def _save_cache() -> None:
    _CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = _CACHE_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(_cache, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, _CACHE_FILE)
    try:
        os.chmod(_CACHE_FILE, 0o600)
    except OSError:
        pass


def save_catalog_result(base_url: str, api_key: str, result: dict) -> None:
    models = {}
    for item in result.get("models") or []:
        model_id = str(item.get("id") or "").strip()
        if not model_id:
            continue
        models[model_id] = {
            "id": model_id,
            "display_name": item.get("display_name") or "",
            "status": item.get("status") or "",
            "pricing": item.get("pricing") if isinstance(item.get("pricing"), dict) else None,
            "capabilities": item.get("capabilities") if isinstance(item.get("capabilities"), dict) else None,
            "stats": item.get("stats") if isinstance(item.get("stats"), dict) else None,
            "official_model": item.get("official_model") or "",
            "official_tier": item.get("official_tier") or "",
            "official": bool(item.get("official")),
            "recommended": bool(item.get("recommended")),
            "recommend_rank": item.get("recommend_rank"),
            "category": item.get("category") or "",
            "price_source": item.get("price_source") or "",
            "video_api_style": item.get("video_api_style") or "",
            "submit_path": item.get("submit_path") or "",
            "tags": item.get("tags") if isinstance(item.get("tags"), list) else [],
        }
    entry = {
        "base_url": str(base_url or "").rstrip("/"),
        "fetched_at": time.time(),
        "catalog": result.get("catalog") if isinstance(result.get("catalog"), dict) else {},
        "models": models,
    }
    with _LOCK:
        _cache[_cache_key(base_url, api_key)] = entry
        _save_cache()
    logger.info(
        "模型目录缓存已更新 base=%s models=%s updated_at=%s",
        entry["base_url"],
        len(models),
        entry["catalog"].get("updated_at"),
    )


def _entry(base_url: str, api_key: str) -> Optional[dict]:
    with _LOCK:
        return _cache.get(_cache_key(base_url, api_key))


def models_for(base_url: str, api_key: str) -> dict:
    entry = _entry(base_url, api_key)
    if not entry:
        return {}
    models = entry.get("models")
    return models if isinstance(models, dict) else {}


def models_for_active() -> dict:
    from relay_config import get_api_key, get_base_url
    return models_for(get_base_url(), get_api_key())


def models_for_base(base_url: str) -> dict:
    normalized = str(base_url or "").rstrip("/")
    with _LOCK:
        for entry in _cache.values():
            if str(entry.get("base_url") or "").rstrip("/") == normalized:
                models = entry.get("models")
                return models if isinstance(models, dict) else {}
    return {}


def pricing_for_model(model_id: str, *, base_url: str = "") -> dict | None:
    """只返回上游缓存的租户价；没有动态价格就是 None。"""
    models = models_for_base(base_url) if base_url else models_for_active()
    entry = models.get(str(model_id or "").strip()) or {}
    pricing = entry.get("pricing")
    return pricing if isinstance(pricing, dict) else None


def _normalize_duration_values(values) -> list[int]:
    if not isinstance(values, (list, tuple, set)):
        return []
    result = []
    for value in values:
        try:
            seconds = int(value)
        except (TypeError, ValueError):
            continue
        if seconds > 0 and seconds not in result:
            result.append(seconds)
    return sorted(result)


def _duration_range(minimum, maximum) -> list[int]:
    try:
        minimum = int(minimum or 0)
        maximum = int(maximum or 0)
    except (TypeError, ValueError):
        return []
    if minimum > 0 and maximum >= minimum:
        return list(range(minimum, maximum + 1))
    return []


def _resolution_duration_map(caps: dict) -> dict[str, list[int]]:
    """读取分分辨率时长；兼容 map、列表和 min/max 三种下发形式。"""
    raw = caps.get("duration_by_resolution")
    if not isinstance(raw, dict):
        raw = caps.get("resolution_durations")
    if not isinstance(raw, dict):
        # 兼容 capabilities.duration_ranges: {"720p": {"min": 4, "max": 10}}。
        raw = caps.get("duration_ranges")
    result: dict[str, list[int]] = {}
    if not isinstance(raw, dict):
        return result
    for resolution, rule in raw.items():
        key = str(resolution or "").strip().lower()
        if not key:
            continue
        values = _normalize_duration_values(rule)
        if not values and isinstance(rule, dict):
            values = _duration_range(
                rule.get("min", rule.get("duration_min")),
                rule.get("max", rule.get("duration_max")),
            )
        if values:
            result[key] = values
    return result


def duration_options_for_active(model_id: str, resolution: str = "") -> list[int]:
    """返回可提交时长；指定清晰度时优先使用该档自己的范围。

    只有该清晰度存在独立规则时才收窄；其他清晰度和老网关仍回退到模型总范围。
    """
    entry = models_for_active().get(str(model_id or "").strip()) or {}
    caps = entry.get("capabilities") if isinstance(entry.get("capabilities"), dict) else {}
    by_resolution = _resolution_duration_map(caps)
    normalized_resolution = str(resolution or "").strip().lower()
    if normalized_resolution and by_resolution.get(normalized_resolution):
        return by_resolution[normalized_resolution]
    values = _duration_range(caps.get("duration_min"), caps.get("duration_max"))
    if values:
        return values
    return _normalize_duration_values(caps.get("durations"))


def resolution_duration_options(
    model_id: str,
    resolution: str,
    fallback: list[int] | None = None,
) -> list[int]:
    """合并本地已核实的分档限制与上游动态能力。"""
    from generators.newapi_models import spec_for

    spec = spec_for(model_id)
    local = _resolution_duration_map(spec)
    selected = str(resolution or "").strip().lower()
    entry = models_for_active().get(str(model_id or "").strip()) or {}
    caps = entry.get("capabilities") if isinstance(entry.get("capabilities"), dict) else {}
    dynamic_by_resolution = _resolution_duration_map(caps)
    if selected and dynamic_by_resolution.get(selected):
        return dynamic_by_resolution[selected]
    if selected and local.get(selected):
        return local[selected]
    dynamic = duration_options_for_active(model_id)
    if dynamic:
        return dynamic
    return [int(value) for value in (fallback or spec.get("durations") or [])]


def duration_map_for_ui(
    model_id: str,
    resolutions: list[str],
    capabilities: dict | None = None,
) -> dict[str, list[int]]:
    """生成前端分清晰度时长表；只返回确实与总范围不同的档位。"""
    from generators.newapi_models import spec_for

    spec = spec_for(model_id)
    local = _resolution_duration_map(spec)
    if capabilities is None:
        entry = models_for_active().get(str(model_id or "").strip()) or {}
        capabilities = entry.get("capabilities") if isinstance(entry.get("capabilities"), dict) else {}
    dynamic = _resolution_duration_map(capabilities or {})
    result = {}
    for resolution in resolutions:
        key = str(resolution or "").strip().lower()
        values = dynamic.get(key) or local.get(key)
        if values:
            result[key] = values
    return result


def prompt_max_chars_for_active(model_id: str) -> int:
    """按上游 capabilities.prompt_max_chars 返回该模型提示词上限。

    缺字段（老网关/未学习到）时按网关默认 30000 兜底，与前端展示同口径。
    """
    entry = models_for_active().get(str(model_id or "").strip()) or {}
    caps = entry.get("capabilities") if isinstance(entry.get("capabilities"), dict) else {}
    try:
        value = int(caps.get("prompt_max_chars") or 0)
    except (TypeError, ValueError):
        value = 0
    return value if value > 0 else DEFAULT_PROMPT_MAX_CHARS


def ref_image_cap_for_active(model_id: str, fallback: int = 0) -> int:
    """按上游 capabilities.ref_image_cap 返回参考图上限，缺失回退本地 spec。

    与 ui_models 展示同口径：上游动态值（如 Seedance 2.5 的 30 张）优先，
    否则前端显示 30 张而后端按静态 9 张拦截/截断。
    """
    entry = models_for_active().get(str(model_id or "").strip()) or {}
    caps = entry.get("capabilities") if isinstance(entry.get("capabilities"), dict) else {}
    try:
        value = int(caps.get("ref_image_cap") or 0)
    except (TypeError, ValueError):
        value = 0
    if value > 0:
        return value
    if fallback > 0:
        return fallback
    from generators.newapi_models import REF_IMAGE_CAP, spec_for
    return int(spec_for(model_id).get("ref_image_cap") or REF_IMAGE_CAP)


def catalog_for_active() -> dict:
    from relay_config import get_api_key, get_base_url
    entry = _entry(get_base_url(), get_api_key())
    return (entry or {}).get("catalog") or {}


def is_fresh(base_url: str, api_key: str) -> bool:
    entry = _entry(base_url, api_key)
    if not entry:
        return False
    try:
        return (time.time() - float(entry.get("fetched_at") or 0)) < CACHE_TTL_SECONDS
    except (TypeError, ValueError):
        return False


async def refresh_catalog(base_url: str, api_key: str, *, force: bool = False) -> bool:
    if not base_url or not api_key:
        return False
    if not force and is_fresh(base_url, api_key):
        return True
    from relay_client import RelayClientError, fetch_models
    try:
        result = await fetch_models(base_url, api_key)
    except RelayClientError as exc:
        logger.warning("模型目录刷新失败 base=%s error=%s", base_url, exc)
        return False
    save_catalog_result(base_url, api_key, result)
    return True


async def refresh_active_catalog(*, force: bool = False) -> bool:
    from relay_config import get_api_key, get_base_url
    return await refresh_catalog(get_base_url(), get_api_key(), force=force)
