# -*- coding: utf-8 -*-
"""电脑版本机离线语音转写接口。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from api.auth import require_access_token
import local_asr as asr

router = APIRouter(prefix="/api/v1", tags=["local-asr"])


class LocalModelRequest(BaseModel):
    base_url: str = Field(default="", max_length=500)


class LocalTranscribeRequest(BaseModel):
    url: str = Field(default="", max_length=1000)
    aweme_id: str = Field(default="", max_length=64)


@router.get("/local-asr/status", dependencies=[Depends(require_access_token)])
def local_asr_status():
    return asr.status()


@router.get("/local-asr/job", dependencies=[Depends(require_access_token)])
def local_asr_job():
    return {"job": asr._job_snapshot()}


@router.post("/local-asr/model", dependencies=[Depends(require_access_token)])
def local_asr_download_model(body: LocalModelRequest):
    try:
        job = asr.start_download_model(body.base_url)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"ok": True, "job": job}


@router.delete("/local-asr/model", dependencies=[Depends(require_access_token)])
def local_asr_delete_model():
    try:
        result = asr.delete_model()
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {**result, "status": asr.status()}


@router.post("/local-asr/transcribe", dependencies=[Depends(require_access_token)])
def local_asr_transcribe(body: LocalTranscribeRequest):
    try:
        job = asr.start_transcribe(body.url, body.aweme_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"ok": True, "job": job}


@router.post("/local-asr/resolve", dependencies=[Depends(require_access_token)])
def local_asr_resolve(body: LocalTranscribeRequest):
    try:
        return {"ok": True, "work": asr.resolve_link(body.url, body.aweme_id)}
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/local-asr/video", dependencies=[Depends(require_access_token)])
def local_asr_video(body: LocalTranscribeRequest):
    try:
        job = asr.start_download_video(body.url, body.aweme_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"ok": True, "job": job}


@router.post("/local-asr/cancel", dependencies=[Depends(require_access_token)])
def local_asr_cancel():
    return asr.cancel_job()
