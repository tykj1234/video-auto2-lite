@echo off
chcp 65001 >nul
cd /d "%~dp0server"

if not exist ".venv\Scripts\python.exe" (
  echo 首次运行：正在创建 Python 虚拟环境...
  python -m venv .venv
  if errorlevel 1 (
    echo 创建虚拟环境失败，请确认已安装 Python 3.10 或更高版本。
    pause
    exit /b 1
  )
  echo 正在安装服务端依赖...
  ".venv\Scripts\python.exe" -m pip install -r requirements.txt
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

if not exist ".env" (
  ".venv\Scripts\python.exe" bootstrap_env.py
  if errorlevel 1 (
    echo 生成 .env 失败。
    pause
    exit /b 1
  )
)

cd /d "%~dp0server\app"
echo VideoAuto2 Lite 服务端：http://127.0.0.1:8765
echo 按 Ctrl+C 停止
"..\.venv\Scripts\python.exe" -m uvicorn main:app --host 127.0.0.1 --port 8765
pause
