@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================================
echo   Sky Recording Forge - 自动启动
echo ============================================================
echo.

REM ---------- 1. 环境检查 ----------
where adb >nul 2>&1
if errorlevel 1 (
    echo [错误] 找不到 adb，请把 platform-tools 加入 PATH
    goto :fail
)
echo [OK] adb 已找到

where python >nul 2>&1
if errorlevel 1 (
    echo [错误] 找不到 python
    goto :fail
)
echo [OK] python 已找到

python -c "import frida" >nul 2>&1
if errorlevel 1 (
    echo [错误] frida 未安装，请执行: pip install frida
    goto :fail
)
echo [OK] frida python 模块已安装

if not exist "..\src\recording\configs" (
    echo [错误] 缺少 ..\src\recording\configs 目录
    goto :fail
)
if not exist "..\src\recording\sky_recording_forge_v11.js" (
    echo [错误] 缺少 ..\src\recording\sky_recording_forge_v11.js
    goto :fail
)
if not exist "..\src\recording\sky_recording_forge_v9_cn.js" (
    echo [错误] 缺少 ..\src\recording\sky_recording_forge_v9_cn.js
    goto :fail
)
if not exist "..\src\recording\sky_host.py" (
    echo [错误] 缺少 ..\src\recording\sky_host.py
    goto :fail
)
echo [OK] 配置文件与脚本存在

REM ---------- 2. 设备检查 ----------
adb get-state >nul 2>&1
if errorlevel 1 (
    echo [错误] 未检测到设备，请确认 USB 调试已开启并已授权
    goto :fail
)
echo [OK] 设备已连接

adb shell "su -c 'id'" 2>nul | findstr /i "uid=0" >nul
if errorlevel 1 (
    echo [错误] 设备未 root 或 su 授权失败（请在手机上同意）
    goto :fail
)
echo [OK] root 权限正常

REM ---------- 3. 启动 frida-server ----------
echo [*] 检查 frida-server 文件 ...
adb shell "su -c 'ls /data/local/tmp/frida-server'" >nul 2>&1
if errorlevel 1 (
    echo [错误] 找不到 /data/local/tmp/frida-server
    echo        请先用 adb push 把 frida-server 推上去并 chmod +x
    goto :fail
)
echo [OK] frida-server 文件存在

echo [*] 启动 frida-server ...
adb shell "su -c 'nohup /data/local/tmp/frida-server >/dev/null 2>&1 &'"
timeout /t 3 /nobreak >nul

REM 探测是否连通
python -c "import frida; frida.get_usb_device(timeout=3)" >nul 2>&1
if errorlevel 1 (
    echo [错误] 连接 frida-server 失败
    echo        请手动运行: adb shell su -c /data/local/tmp/frida-server
    echo        并检查版本是否与 pip 里的 frida 匹配
    goto :fail
)
echo [OK] frida-server 可用

REM ---------- 4. 启动 host ----------
echo.
echo [*] 启动 sky_host.py ...（请确保游戏已在前台运行）
echo ============================================================
cd /d "%~dp0..\src\recording"
python sky_host.py
set RC=%errorlevel%
cd /d "%~dp0"
echo ============================================================
echo [*] sky_host.py 已退出 (code=%RC%)
pause
exit /b %RC%

:fail
echo.
pause
exit /b 1