<#
  Возвращает сохранённое состояние входа из последнего снимка.
  Ни кода, ни СМС, ни новой записи в «Устройствах» — это та же самая сессия.
#>
param(
    [string]$Profile   = 'D:\raspisaniee\max\profile',
    [string]$Snapshots = 'D:\raspisaniee\max\snapshots',
    [string]$Chrome    = 'C:\Program Files\Google\Chrome\Application\chrome.exe',
    [string]$Url       = 'https://web.max.ru',
    [string]$Snapshot  = ''      # пусто = самый свежий снимок
)

$ErrorActionPreference = 'Stop'

if (-not $Snapshot) {
    $Snapshot = (Get-ChildItem -LiteralPath $Snapshots -Directory -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending | Select-Object -First 1).FullName
}
if (-not $Snapshot) { throw "Снимков нет в $Snapshots" }
if (-not (Test-Path $Snapshot)) { throw "Снимок не найден: $Snapshot" }

$deadline = (Get-Date).AddSeconds(20)
do {
    $procs = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" |
        Where-Object { $_.CommandLine -like "*$Profile*" }
    if (-not $procs) { break }
    $procs | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 700
} while ((Get-Date) -lt $deadline)
Start-Sleep -Milliseconds 1200

New-Item -ItemType Directory -Force -Path $Profile | Out-Null
# /MIR: в профиле остаётся ровно то, что в снимке
robocopy $Snapshot $Profile /MIR /COPY:DAT /R:1 /W:1 /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy не смог восстановить профиль (код $LASTEXITCODE)" }

Write-Host "Восстановлено из снимка: $Snapshot" -ForegroundColor Green
Start-Process -FilePath $Chrome -ArgumentList @(
    "--user-data-dir=$Profile",
    '--profile-directory=Default',
    "--app=$Url"
)

