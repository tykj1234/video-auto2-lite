# -*- coding: utf-8 -*-
"""video2 Lite API 入口。"""
from __future__ import annotations

import asyncio
import logging
import os
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from api import balance, local_asr as local_asr_api, models, relay_proxy, settings as settings_api, uploads, videos
from logging_setup import LOG_FILE, configure_logging
from model_catalog import load_catalog_cache, refresh_active_catalog
from relay_config import load_runtime_relay_config
from storage.database import init_db, recover_stale_tasks
from services.task_worker import start_worker, stop_worker

configure_logging()
logger = logging.getLogger("video2.api")


async def _catalog_refresh_loop():
    while True:
        try:
            await refresh_active_catalog()
        except Exception:
            logger.exception("model catalog refresh failed")
        await asyncio.sleep(30 * 60)


@asynccontextmanager
async def lifespan(app: FastAPI):
    load_runtime_relay_config()
    load_catalog_cache()
    init_db()
    recovered = recover_stale_tasks()
    if recovered:
        logger.warning("recovered stale running tasks count=%s", recovered)
    start_worker()
    refresh_task = asyncio.create_task(_catalog_refresh_loop())
    logger.info("service startup version=0.1.0 log_file=%s", LOG_FILE)
    try:
        yield
    finally:
        refresh_task.cancel()
        stop_worker()


app = FastAPI(title="VideoAuto2 Lite API", version="0.1.0", lifespan=lifespan)


@app.middleware("http")
async def access_log(request: Request, call_next):
    started = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:
        logger.exception(
            "request failed method=%s path=%s", request.method, request.url.path
        )
        raise
    elapsed_ms = int((time.perf_counter() - started) * 1000)
    logger.info(
        "request method=%s path=%s status=%s elapsed_ms=%s",
        request.method,
        request.url.path,
        response.status_code,
        elapsed_ms,
    )
    return response


@app.exception_handler(HTTPException)
async def http_exception_log(request: Request, exc: HTTPException):
    logger.warning(
        "http error method=%s path=%s status=%s detail=%s",
        request.method,
        request.url.path,
        exc.status_code,
        exc.detail,
    )
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail},
        headers=exc.headers,
    )

# Electron 主进程调用不经过浏览器 CORS；保留 localhost 仅用于开发调试。
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(balance.router)
app.include_router(local_asr_api.router)
app.include_router(models.router)
app.include_router(relay_proxy.router)
app.include_router(settings_api.router)
app.include_router(uploads.router)
app.include_router(videos.router)


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "version": os.getenv("VIDEO2_APP_VERSION", "0.1.0"),
    }
