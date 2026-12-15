@echo off
rem Production helper. Usage: prod help  (scripts\prod.ps1)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\prod.ps1" %*
