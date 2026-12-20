# -*- coding: utf-8 -*-
"""跑测试一律不访问真实网络。

真实供应商接口按次计费，冒烟测试只需要模拟响应。这里给 httpx 的客户端兜一层：
测试自己装了模拟通道就原样放行，没装的请求一律在本地报连接错误，不会发出去。
只在域名解析上拦不够：本机配了网络代理时，请求直接发给代理，不经过域名解析。
后端所有出站请求都经由 httpx.AsyncClient / httpx.Client，兜住这两处就够了。
"""
from __future__ import annotations

import httpx
import pytest

REAL_ASYNC_CLIENT = httpx.AsyncClient
REAL_CLIENT = httpx.Client


def _refuse(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("测试环境不访问真实网络", request=request)


REFUSING_TRANSPORT = httpx.MockTransport(_refuse)


def _guarded(real_client):
    def factory(*args, **kwargs):
        # 指定了通道就不走环境变量里的代理设置。
        if kwargs.get("transport") is None:
            kwargs["transport"] = REFUSING_TRANSPORT
        return real_client(*args, **kwargs)

    return factory


@pytest.fixture(autouse=True)
def _no_real_network(monkeypatch):
    monkeypatch.setattr(httpx, "AsyncClient", _guarded(REAL_ASYNC_CLIENT))
    monkeypatch.setattr(httpx, "Client", _guarded(REAL_CLIENT))
    yield
