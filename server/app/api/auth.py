# -*- coding: utf-8 -*-
"""极简访问令牌鉴权，不做用户注册。"""
from __future__ import annotations

import hmac

from fastapi import Header, HTTPException

from config import settings


def require_access_token(authorization: str | None = Header(default=None)) -> None:
    if not settings.access_token:
        raise HTTPException(status_code=503, detail="服务端未配置 VIDEO2_ACCESS_TOKEN")
    expected = f"Bearer {settings.access_token}"
    if not authorization or not hmac.compare_digest(authorization, expected):
        raise HTTPException(status_code=401, detail="访问令牌无效")
