# 11-dic-2026 (OK del Lic.): oculta las 3 tareas de Multidespacho y crea las corridas de noche que faltaban
# (CDMX boletin 19:00 y Edomex correo 19:40), ya sin ventana. Correr en PowerShell COMO ADMINISTRADOR.
$R = 'C:\Users\Ruben\Desktop\ROBOTS'
$vbs = Join-Path $R 'oculto.vbs'
if (-not (Test-Path $vbs)) { Write-Host "Falta $vbs"; exit 1 }

# 1) Multidespacho sin ventana (solo si su .bat no se queda esperando una tecla)
$multi = @{ 'CDMX Multidespacho Control de Expedientes' = 'CDMX-MULTIDESPACHO';
            'Edomex Multidespacho Control de Expedientes' = 'EDOMEX-MULTIDESPACHO';
            'Federal Multidespacho Control de Expedientes' = 'FEDERAL-MULTIDESPACHO' }
foreach ($tarea in $multi.Keys) {
    $dir = Join-Path $R $multi[$tarea]; $bat = Join-Path $dir 'run_diario.bat'
    if (-not (Get-ScheduledTask -TaskName $tarea -ErrorAction SilentlyContinue)) { Write-Host "No existe la tarea: $tarea"; continue }
    if (-not (Test-Path $bat)) { Write-Host "No existe $bat"; continue }
    if (Select-String -Path $bat -Pattern '^\s*pause' -Quiet) { Write-Host "OJO: $bat tiene 'pause', NO la oculto"; continue }
    $a = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`" `"$bat`"" -WorkingDirectory $dir
    Set-ScheduledTask -TaskName $tarea -Action $a | Out-Null
    Write-Host "Oculta: $tarea"
}

# 2) Corridas de noche que faltaban (mismo estilo que las demas: solo con la sesion iniciada)
$noche = @(
    @{ Nombre = 'Robot CDMX Expertos Laborales Noche';   Carpeta = 'CDMX';          Hora = '19:00' },
    @{ Nombre = 'Robot Edomex Expertos Laborales Noche'; Carpeta = 'edomex_correo'; Hora = '19:40' }
)
$ajustes = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
foreach ($n in $noche) {
    $dir = Join-Path $R $n.Carpeta; $bat = Join-Path $dir 'run_diario.bat'
    if (-not (Test-Path $bat)) { Write-Host "No existe $bat"; continue }
    if (Get-ScheduledTask -TaskName $n.Nombre -ErrorAction SilentlyContinue) { Write-Host "Ya existia: $($n.Nombre)"; continue }
    $a = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`" `"$bat`"" -WorkingDirectory $dir
    $t = New-ScheduledTaskTrigger -Daily -At $n.Hora
    Register-ScheduledTask -TaskName $n.Nombre -Action $a -Trigger $t -Settings $ajustes | Out-Null
    Write-Host "Creada: $($n.Nombre) a las $($n.Hora)"
}

Write-Host ""
Get-ScheduledTask | Where-Object { $_.TaskName -match 'Noche|Multidespacho' } | ForEach-Object {
    $i = $_ | Get-ScheduledTaskInfo
    "{0,-48} proxima: {1}" -f $_.TaskName, $i.NextRunTime
}
