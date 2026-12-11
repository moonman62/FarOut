# Register, inspect or remove the nightly ingest task.
#
#   pnpm schedule:show             print the task definition (no registration, no admin)
#   pnpm schedule                  register or update it for the current user
#   pnpm schedule:unregister       stop and remove it
#
# The trigger is 04:30 local (23:30 New York in both winter and summer); the wrapper still waits for
# 23:30 America/New_York exactly, then starts in a hidden PowerShell host,
# so no console window flashes. It runs only while the operator is logged on because it reads the
# local live database; there is no password to store, and StartWhenAvailable heals a missed night.

param(
  [switch]$Register,
  [switch]$Unregister,
  [switch]$Show,
  [string]$TaskName = "FarOut nightly ingest",
  [string]$Time = "04:30"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$taskPath = "\FarOut\"
$wrapper = Join-Path $PSScriptRoot "nightly-ingest.ps1"
$log = Join-Path $root "data/logs/ingest.log"
$contactFile = if ($env:FAROUT_CONTACT_FILE) { $env:FAROUT_CONTACT_FILE } else { Join-Path $root "data/contact.txt" }

if ($Time -notmatch "^\d{2}:\d{2}$") { throw "-Time needs HH:mm, got '$Time'." }

$action = New-ScheduledTaskAction `
  -Execute "powershell.exe" `
  -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$wrapper`"" `
  -WorkingDirectory $root

$trigger = New-ScheduledTaskTrigger -Daily -At $Time

$settings = New-ScheduledTaskSettingsSet `
  -Hidden `
  -StartWhenAvailable `
  -WakeToRun `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Hours 27)

$principal = New-ScheduledTaskPrincipal `
  -UserId "$env:USERDOMAIN\$env:USERNAME" `
  -LogonType Interactive `
  -RunLevel Limited

if ($Show) {
  [ordered]@{
    task_name            = $TaskName
    task_path            = $taskPath
    action               = $action.Execute + " " + $action.Arguments
    wrapper              = $wrapper
    trigger              = [ordered]@{ daily_at = $Time; note = "04:30 local, 23:30 New York; the wrapper aligns" }
    windowless           = -not ($action.Arguments -match "(?<!-WindowStyle )Show")
    hidden               = $true
    start_when_available = $true
    multiple_instances   = "IgnoreNew"
    execution_limit      = "27:00:00"
    interactive_token    = $true
    log                  = $log
    contact_file         = $contactFile
    register             = "powershell -NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Register"
    unregister           = "Unregister-ScheduledTask -TaskName `"$TaskName`" -TaskPath `"$taskPath`" -Confirm:`$false"
  } | ConvertTo-Json -Depth 4 -Compress
  exit 0
}

if (-not $Register -and -not $Unregister) {
  Write-Host "Nothing selected. Use -Register, -Unregister or -Show."
  exit 2
}

if ($Unregister) {
  try { Stop-ScheduledTask -TaskName $TaskName -TaskPath $taskPath -ErrorAction Stop } catch { }
  Unregister-ScheduledTask -TaskName $TaskName -TaskPath $taskPath -Confirm:$false
  Write-Host "Removed '$TaskName' from $taskPath."
  exit 0
}

try {
  Unregister-ScheduledTask -TaskName $TaskName -TaskPath $taskPath -Confirm:$false -ErrorAction Stop
} catch { }

Register-ScheduledTask `
  -TaskName $TaskName `
  -TaskPath $taskPath `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Principal $principal `
  -Description "FarOut nightly EDGAR Form 4 ingest at 23:30 New York. Logs to data/logs/ingest.log; runbook docs/RUNBOOK.md." | Out-Null

Write-Host "Registered '$TaskName' in $taskPath for 04:30 local (23:30 New York); the wrapper waits if needed."
Write-Host "Log: $log"
Write-Host "Stop one run: Stop-ScheduledTask -TaskName `"$TaskName`" -TaskPath `"$taskPath`""
Write-Host "Remove it: pnpm schedule:unregister"



