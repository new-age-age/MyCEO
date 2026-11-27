# Registra o Gestor no Agendador de Tarefas do Windows (sem precisar de administrador):
# inicia ao fazer logon e confere a cada 10 minutos se está no ar.
$vbs = Join-Path $PSScriptRoot "iniciar-oculto.vbs"
$acao = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$vbs`""
$t1 = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$t2 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 10)
$cfg = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName "JaysCo-Gestor" -Action $acao -Trigger $t1,$t2 -Settings $cfg -Description "Servidor do Gestor da Jay's Co. (inicia com o Windows e se recupera de falhas)" -Force | Out-Null
"Tarefa 'JaysCo-Gestor' registrada."
