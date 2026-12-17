@echo off
rem Double-click to set up (or update) the Lab Attendance server on this PC.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
