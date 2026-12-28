@echo off
rem The `lasso` terminal command inside the Windows package (bin\lasso.cmd),
rem run with the app's own Node.js, so a PC needs nothing else installed.
"%~dp0..\runtime\node.exe" --disable-warning=ExperimentalWarning "%~dp0..\app\src\cli\main.js" %*
exit /b %ERRORLEVEL%
