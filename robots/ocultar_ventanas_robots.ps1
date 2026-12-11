# Oculta las ventanas negras de los robots (11-dic-2026, pedido del Lic.).
# Cambia SOLO la accion de las tareas programadas que arrancan un .bat de la carpeta ROBOTS
# (run_diario.bat, mantener_sesion.bat); horarios y todo lo demas se quedan igual.
# No toca entrar.bat ni ver.bat (esos se abren a mano) ni nada de FEDERAL-MULTIDESPACHO.
#
# Uso (PowerShell COMO ADMINISTRADOR, con este archivo y oculto.vbs dentro de la carpeta ROBOTS):
#   powershell -ExecutionPolicy Bypass -File "C:\Users\Ruben\Desktop\ROBOTS\ocultar_ventanas_robots.ps1"
# Para regresar todo como estaba:
#   powershell -ExecutionPolicy Bypass -File "C:\Users\Ruben\Desktop\ROBOTS\ocultar_ventanas_robots.ps1" -Deshacer
param([switch]$Deshacer)

$ErrorActionPreference = 'Stop'
$carpeta = $PSScriptRoot
$vbs = Join-Path $carpeta 'oculto.vbs'
$respaldo = Join-Path $carpeta 'respaldo_tareas_robots.json'

if ($Deshacer) {
    if (-not (Test-Path $respaldo)) { Write-Host "No hay respaldo ($respaldo). Nada que deshacer."; exit 1 }
    $filas = Get-Content $respaldo -Raw | ConvertFrom-Json
    foreach ($f in $filas) {
        $dir = $f.WorkingDirectory
        if (-not $dir) { $dir = $carpeta }
        if ($f.Arguments) { $acc = New-ScheduledTaskAction -Execute $f.Execute -Argument $f.Arguments -WorkingDirectory $dir }
        else { $acc = New-ScheduledTaskAction -Execute $f.Execute -WorkingDirectory $dir }
        Set-ScheduledTask -TaskName $f.TaskName -TaskPath $f.TaskPath -Action $acc | Out-Null
        Write-Host "Regresada: $($f.TaskName)"
    }
    Write-Host "Listo: las tareas quedaron como estaban."
    exit 0
}

if (-not (Test-Path $vbs)) { Write-Host "Falta oculto.vbs en $carpeta. Copialo ahi y vuelve a correr."; exit 1 }

$cambios = @(); $respaldoFilas = @()
foreach ($t in Get-ScheduledTask) {
    if ($t.Actions.Count -ne 1) { continue }
    $a = $t.Actions[0]
    if (-not $a.Execute) { continue }
    $todo = "$($a.Execute) $($a.Arguments)"
    if ($todo -match '(?i)wscript') { continue }                       # ya esta oculta
    if ($todo -match '(?i)MULTIDESPACHO') { continue }                 # otro sistema: no tocar
    if ($todo -notmatch '(?i)\\ROBOTS\\') { continue }
    $m = [regex]::Match($todo, '(?i)([A-Z]:\\[^"]*?\\(run_diario|mantener_sesion)\.bat)')
    if (-not $m.Success) { continue }
    $bat = $m.Groups[1].Value
    if (-not (Test-Path $bat)) { Write-Host "OJO, no existe $bat (tarea $($t.TaskName)): no la cambio."; continue }
    $respaldoFilas += [pscustomobject]@{ TaskName = $t.TaskName; TaskPath = $t.TaskPath; Execute = $a.Execute;
        Arguments = $a.Arguments; WorkingDirectory = $a.WorkingDirectory }
    $cambios += [pscustomobject]@{ Tarea = $t; Bat = $bat }
}

if ($cambios.Count -eq 0) { Write-Host "No encontre tareas de robots por cambiar (quiza ya estan ocultas)."; exit 0 }

# Respaldo antes de cambiar (si ya hay uno, se agregan solo las nuevas)
if (Test-Path $respaldo) {
    $viejo = @(Get-Content $respaldo -Raw | ConvertFrom-Json)
    $respaldoFilas = @($viejo) + @($respaldoFilas | Where-Object { $n = $_.TaskName; -not ($viejo | Where-Object { $_.TaskName -eq $n }) })
}
$respaldoFilas | ConvertTo-Json | Set-Content -Path $respaldo -Encoding UTF8

foreach ($c in $cambios) {
    $acc = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`" `"$($c.Bat)`"" -WorkingDirectory (Split-Path $c.Bat)
    Set-ScheduledTask -TaskName $c.Tarea.TaskName -TaskPath $c.Tarea.TaskPath -Action $acc | Out-Null
    Write-Host "Oculta: $($c.Tarea.TaskName)  ->  $($c.Bat)"
}
Write-Host ""
Write-Host "Listo: $($cambios.Count) tarea(s) sin ventana. Respaldo en $respaldo"
