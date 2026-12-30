@echo off
setlocal
rem Optional Visual Studio environment; do not require a machine-specific path.
if exist "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" (
  call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul
)
pushd "%~dp0app-desktop"
if errorlevel 1 exit /b 1
call npm ci --no-audit --no-fund
if errorlevel 1 (
  popd
  exit /b 1
)
call npm run build
set "BUILD_RESULT=%ERRORLEVEL%"
popd
endlocal & exit /b %BUILD_RESULT%
