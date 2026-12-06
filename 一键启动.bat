@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "SERVER_STARTED=0"

curl -sS --max-time 2 http://127.0.0.1:8765/api/health >nul 2>&1
if errorlevel 1 (
  echo 正在启动服务端...
  start "VideoAuto2 服务端" /D "%~dp0" cmd /k "启动服务端.bat"
  set "SERVER_STARTED=1"
) else (
  echo 服务端已在运行。
)

echo 正在等待服务端就绪...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$deadline=(Get-Date).AddSeconds(180); while((Get-Date) -lt $deadline){ try { $r=Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8765/api/health' -TimeoutSec 2; if($r.StatusCode -eq 200){ exit 0 } } catch {}; Start-Sleep -Milliseconds 800 }; exit 1"

if errorlevel 1 (
  echo.
  echo 服务端启动失败或超时。请查看“VideoAuto2 服务端”窗口中的报错。
  pause
  exit /b 1
)

echo 服务端已就绪，正在启动客户端...
start "VideoAuto2 客户端" /D "%~dp0" cmd /k "启动客户端.bat"

if "%SERVER_STARTED%"=="1" (
  echo.
  echo 已打开服务端和客户端两个窗口。关闭对应窗口即可停止程序。
)
exit /b 0
