@echo off
cd /d "%~dp0"
node edomex_tribunal.js --solo-sesion >> robot.log 2>&1
