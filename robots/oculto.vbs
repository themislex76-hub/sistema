' Arranca un .bat de robot SIN abrir ventana negra (11-dic-2026, pedido del Lic.).
' Lo usan las tareas programadas: wscript.exe "...\ROBOTS\oculto.vbs" "...\ROBOTS\<robot>\run_diario.bat"
' El .bat ya guarda todo en robot.log, asi que no se pierde nada.
Option Explicit
Dim sh, fso, bat
If WScript.Arguments.Count < 1 Then WScript.Quit 1
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
bat = WScript.Arguments(0)
If Not fso.FileExists(bat) Then WScript.Quit 2
sh.CurrentDirectory = fso.GetParentFolderName(bat)
' 0 = ventana oculta; True = espera a que termine (asi el Programador de tareas ve el resultado)
WScript.Quit sh.Run("cmd.exe /c """ & bat & """", 0, True)
