# -*- coding: utf-8 -*-
"""中转站只读客户端：连通性探测与视频模型目录。"""
from __future__ import annotations

import time
from typing import Optional

import httpx

from generators.newapi_models import is_gateway_video_model
from relay_config import redact_secret


class RelayClientError(RuntimeError):
    pass


def _normalize_base(base_url: str) -> str:
    from relay_config import normalize_base_url
    base = normalize_base_url(base_url)
    if not base.startswith(("http://", "https://")):
        raise RelayClientError("中转地址必须以 http:// 或 https:// 开头")
    return base


def _error_detail(response: httpx.Response) -> tuple[str, str]:
    try:
        payload = response.json()
    except ValueError:
        return "", (response.text or "").strip()[:300]
    error = payload.get("error") if isinstance(payload, dict) else None
    if isinstance(error, dict):
        return str(error.get("code") or ""), str(error.get("message") or "")
    if isinstance(payload, dict):
        return str(payload.get("code") or ""), str(payload.get("message") or "")
    return "", ""


def _auth_error_message(status: int, code: str, message: str) -> str:
    low_code = code.lower()
    if low_code == "key_pending":
        return "中转 API Key 待平台审核：请在中转后台批准该 Key 后再试"
    if low_code in ("key_disabled", "key_expired"):
        return "中转 API Key 已禁用或过期：请在中转门户重新创建或续期"
    if low_code == "tenant_suspended":
        return "中转租户已被停用：请联系平台管理员"
    if low_code == "ip_not_allowed":
        return "中转拦截了当前来源 IP：请检查 Key 的 IP 白名单"
    if low_code == "region_mismatch":
        return "中转拦截了当前地区：请检查 Key 的地区锁定"
    if low_code in ("invalid_api_key", "invalid_token"):
        return "中转 API Key 无效或已过期"
    if status == 401:
        return "中转 API Key 无效或未被识别"
    detail = f"{code}: {message}" if code or message else "无详细返回"
    return f"中转拒绝访问模型列表（HTTP {status}，{detail}）"


def _extract_models(payload) -> list[dict]:
    rows = payload
    if isinstance(payload, dict):
        for key in ("data", "models", "items"):
            value = payload.get(key)
            if isinstance(value, list):
                rows = value
                break
    if not isinstance(rows, list):
        return []
    out = []
    for row in rows:
        if isinstance(row, str):
            model_id, owned_by = row.strip(), ""
            display_name, status = "", ""
            pricing = capabilities = stats = None
            official_model = official_tier = category = ""
            price_source = video_api_style = submit_path = ""
            official = recommended = False
            recommend_rank = None
            tags = []
        elif isinstance(row, dict):
            model_id = str(
                row.get("id") or row.get("model_name") or row.get("name") or ""
            ).strip()
            owned_by = str(row.get("owned_by") or row.get("provider") or "").strip()
            display_name = str(row.get("display_name") or "").strip()
            status = str(row.get("status") or "").strip()
            pricing = row.get("pricing") if isinstance(row.get("pricing"), dict) else None
            capabilities = (
                row.get("capabilities") if isinstance(row.get("capabilities"), dict) else None
            )
            stats = row.get("stats") if isinstance(row.get("stats"), dict) else None
            official_model = str(row.get("official_model") or "").strip()
            official_tier = str(row.get("official_tier") or "").strip()
            category = str(row.get("category") or "").strip()
            price_source = str(row.get("price_source") or "").strip()
            video_api_style = str(row.get("video_api_style") or "").strip()
            submit_path = str(row.get("submit_path") or "").strip()
            official = bool(row.get("official"))
            recommended = bool(row.get("recommended"))
            try:
                recommend_rank = int(row.get("recommend_rank"))
            except (TypeError, ValueError):
                recommend_rank = None
            raw_tags = row.get("tags")
            tags = [
                str(item).strip()
                for item in raw_tags
                if str(item).strip()
            ] if isinstance(raw_tags, list) else []
        else:
            continue
        if not model_id:
            continue
        out.append(
            {
                "id": model_id,
                "owned_by": owned_by,
                "is_video": is_gateway_video_model(
                    model_id,
                    owned_by,
                    include_channels=True,
                    capabilities=capabilities,
                ),
                "display_name": display_name,
                "status": status,
                "pricing": pricing,
                "capabilities": capabilities,
                "stats": stats,
                "official_model": official_model,
                "official_tier": official_tier,
                "official": official,
                "recommended": recommended,
                "recommend_rank": recommend_rank,
                "category": category,
                "price_source": price_source,
                "video_api_style": video_api_style,
                "submit_path": submit_path,
                "tags": tags,
            }
        )
    # 同一模型可能来自多个渠道，仍按 id 去重。
    seen = set()
    unique = []
    for item in out:
        if item["id"] in seen:
            continue
        seen.add(item["id"])
        unique.append(item)
    return unique


async def fetch_models(base_url: str, api_key: str) -> dict:
    base = _normalize_base(base_url)
    key = str(api_key or "").strip()
    if not key:
        raise RelayClientError("未配置中转 API Key")

    started = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(15.0)) as client:
            response = await client.get(
                f"{base}/v1/models",
                headers={"Authorization": f"Bearer {key}"},
            )
    except httpx.HTTPError as exc:
        # 异常文字可能带出请求头里的 Key，打码后再拼进报错。
        raise RelayClientError(f"连接中转失败：{redact_secret(exc, key)}") from exc

    latency_ms = int((time.perf_counter() - started) * 1000)
    if response.status_code in (401, 403):
        code, message = _error_detail(response)
        raise RelayClientError(
            redact_secret(_auth_error_message(response.status_code, code, message), key)
        )
    if response.status_code >= 400:
        code, message = _error_detail(response)
        detail = f"{code}: {message}" if code or message else (response.text or "")[:300]
        # 个别网关会在报错里回显 Key，这段文字会进日志和界面。
        raise RelayClientError(f"中转返回 HTTP {response.status_code}：{redact_secret(detail, key)}")

    try:
        payload = response.json()
    except ValueError as exc:
        raise RelayClientError("中转模型列表不是合法 JSON") from exc

    models = _extract_models(payload)
    video_models = [item for item in models if item["is_video"]]
    catalog = payload.get("catalog") if isinstance(payload, dict) else None
    return {
        "ok": True,
        "base_url": base,
        "latency_ms": latency_ms,
        "model_count": len(models),
        "video_model_count": len(video_models),
        "models": models,
        "video_models": video_models,
        "catalog": catalog if isinstance(catalog, dict) else {},
    }


async def fetch_model_stats(base_url: str, api_key: str, limit: int = 100) -> dict:
    """从 Ark 任务列表计算最近任务成功率；失败时返回空字典，不阻塞模型同步。"""
    base = _normalize_base(base_url)
    key = str(api_key or "").strip()
    if not key:
        return {}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(20.0)) as client:
            response = await client.get(
                f"{base}/api/v3/contents/generations/tasks",
                params={"page_num": 1, "page_size": max(1, min(limit, 100))},
                headers={"Authorization": f"Bearer {key}"},
            )
    except httpx.HTTPError:
        return {}
    if response.status_code != 200:
        return {}
    try:
        payload = response.json()
    except ValueError:
        return {}
    items = payload.get("items") if isinstance(payload, dict) else None
    if not isinstance(items, list):
        return {}

    counts: dict[str, dict] = {}
    success = {"completed", "succeeded", "success", "done"}
    failed = {"failed", "failure", "fail", "error", "cancelled", "canceled", "expired"}
    for item in items:
        if not isinstance(item, dict):
            continue
        model = str(item.get("model") or "").strip()
        status = str(item.get("status") or "").strip().lower()
        if not model:
            continue
        bucket = counts.setdefault(model, {"success": 0, "failure": 0})
        if status in success:
            bucket["success"] += 1
        elif status in failed:
            bucket["failure"] += 1

    stats = {}
    for model, bucket in counts.items():
        total = bucket["success"] + bucket["failure"]
        if total <= 0:
            continue
        stats[model] = {
            "success": bucket["success"],
            "failure": bucket["failure"],
            "total": total,
            "success_rate": round(bucket["success"] / total, 4),
            "window": f"最近 {total} 条已结束任务",
        }
    return stats


def account_summary(models_result: dict) -> str:
    return (
        f"连接成功，{models_result.get('latency_ms', 0)}ms；"
        f"共 {models_result.get('model_count', 0)} 个模型，"
        f"识别到 {models_result.get('video_model_count', 0)} 个视频模型"
    )


def validate_candidate(
    base_url: Optional[str], api_key: Optional[str], current_key: str
) -> tuple[str, str]:
    base = _normalize_base(base_url or "")
    key = str(api_key or "").strip()
    if not key or "*" in key:
        key = current_key
    if not key:
        raise RelayClientError("未配置中转 API Key")
    return base, key
