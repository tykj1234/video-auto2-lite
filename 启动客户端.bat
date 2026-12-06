@echo off
chcp 65001 >nul
cd /d "%~dp0client"

set "VIDEO2_ACCESS_TOKEN="
if exist "..\server\.env" (
  for /f "usebackq tokens=1,* delims==" %%A in ("..\server\.env") do (
    if /i "%%A"=="VIDEO2_ACCESS_TOKEN" set "VIDEO2_ACCESS_TOKEN=%%B"
  )
)

if not defined VIDEO2_ACCESS_TOKEN (
  echo 未读取到访问令牌。请先启动一次 启动服务端.bat 生成 server\.env。
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo 首次运行：正在安装客户端依赖...
  call npm install
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

echo 启动 VideoAuto2 Lite 客户端...
call npm run dev
pause
