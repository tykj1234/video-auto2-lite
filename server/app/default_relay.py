# -*- coding: utf-8 -*-
"""VideoAuto2 默认中转地址白名单。

只有默认中转才允许查询 /v1/balance；其他供应商的 Key 不会被发到我们的接口。
"""
from __future__ import annotations

import os
from urllib.parse import urlparse

_BUILT_IN = {"https://122.51.215.66"}


def _normalized(value: str) -> str:
    text = str(value or "").strip().rstrip("/")
    if not text:
        return ""
    try:
        parsed = urlparse(text)
    except ValueError:
        return ""
    if parsed.scheme != "https" or not parsed.hostname:
        return ""
    host = parsed.hostname.lower()
    port = f":{parsed.port}" if parsed.port and parsed.port != 443 else ""
    return f"https://{host}{port}"


def default_relay_urls() -> set[str]:
    configured = os.getenv("VIDEO2_DEFAULT_RELAY_URLS", "")
    values = {item.strip() for item in configured.split(",") if item.strip()}
    urls = {_normalized(item) for item in (_BUILT_IN | values)}
    return {url for url in urls if url}


def is_default_relay(provider_type: str, base_url: str) -> bool:
    """供应商类型为 newapi 且地址命中默认中转白名单。"""
    return (
        str(provider_type or "").strip().lower() == "newapi"
        and _normalized(base_url) in default_relay_urls()
    )
