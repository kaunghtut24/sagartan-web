@echo off
setlocal enableextensions

rem =====================================================================
rem  SagarTan Web - one-click launcher (Windows)
rem  - locates Node.js (PATH or a sibling node-portable folder)
rem  - downloads llama.cpp + Raj 0.6B on first run (into runtime\)
rem  - starts the server and opens http://localhost:3000/
rem =====================================================================

cd /d "%~dp0"

set "NODE_EXE=node"

rem --- Locate Node.js -------------------------------------------------
where node >nul 2>nul
if not errorlevel 1 goto :foundNode

rem Try a sibling portable Node folder, e.g. ..\node-portable\node-v22-win-x64\node.exe
for /r "%~dp0.." %%I in (node.exe) do if exist "%%I" (
    set "NODE_EXE=%%I"
    goto :foundNode
)

rem Try %LOCALAPPDATA%\node-portable (common portable location)
if exist "%LOCALAPPDATA%\node-portable" (
    for /r "%LOCALAPPDATA%\node-portable" %%I in (node.exe) do if exist "%%I" (
        set "NODE_EXE=%%I"
        goto :foundNode
    )
)

echo [ERROR] Node.js was not found on PATH or in a sibling folder.
echo         Install Node.js 18+ from https://nodejs.org/ and retry.
pause
exit /b 1
:foundNode

echo [1/3] Node.js: %NODE_EXE%
"%NODE_EXE%" --version

rem --- Download runtime assets on first run ---------------------------
if not exist "runtime\bin\llama\llama-mtmd-cli.exe" (
    if not exist "runtime\models\raj-0.6b\Raj-0.6B-Q8_0.gguf" (
        echo [2/3] Downloading llama.cpp + Raj 0.6B model ^(~875 MB^) ...
        "%NODE_EXE%" scripts\download-assets.mjs
        if errorlevel 1 (
            echo [ERROR] Asset download failed. See message above.
            pause
            exit /b 1
        )
    ) else (
        echo [2/3] Runtime model present; assuming llama.cpp build exists.
    )
) else (
    echo [2/3] Runtime assets already present - skipping download.
)

rem --- Start the server and open the browser --------------------------
echo [3/3] Starting SagarTan Web at http://localhost:3000/ ...
start "" http://localhost:3000/
"%NODE_EXE%" server.js

endlocal
