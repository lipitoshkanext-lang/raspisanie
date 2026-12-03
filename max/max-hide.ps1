<#
  «Выход» без выхода: сессия сохраняется в снимок, профиль очищается,
  сайт показывает страницу входа. Серверная сессия НЕ завершается.
  Выполнять только когда вы реально уходите от компьютера.
#>
param(
    [string]$Profile   = 'D:\raspisaniee\max\profile',
    [string]$Snapshots = 'D:\raspisaniee\max\snapshots',
    [string]$Chrome    = 'C:\Program Files\Google\Chrome\Application\chrome.exe',
    [string]$Url       = 'https://web.max.ru',
    [int]$Keep         = 5
)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $Snapshots | Out-Null

function Stop-ProfileChrome {
    param([string]$ProfilePath)
    $deadline = (Get-Date).AddSeconds(20)
    do {
        $procs = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" |
            Where-Object { $_.CommandLine -like "*$ProfilePath*" }
        if (-not $procs) { return }
        $procs | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Milliseconds 700
    } while ((Get-Date) -lt $deadline)
    Start-Sleep -Milliseconds 1200   # дать Chrome отпустить файлы
}

Stop-ProfileChrome -ProfilePath $Profile

if (-not (Test-Path $Profile)) { throw "Нет профиля $Profile — сначала войдите через max-login.ps1" }
$items = Get-ChildItem -LiteralPath $Profile -Force
if (-not ($items | Where-Object Name -eq 'Default')) {
    Write-Warning 'В профиле не видно каталога Default: возможно, вход ещё не выполнен.'
}

$dest = Join-Path $Snapshots (Get-Date -Format 'yyyy-MM-dd_HHmmss')
New-Item -ItemType Directory -Force -Path $dest | Out-Null
robocopy $Profile $dest /E /COPY:DAT /R:1 /W:1 /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy не смог скопировать профиль (код $LASTEXITCODE)" }

# проверяем, что снимок непустой, и только потом чистим профиль
if (-not (Get-ChildItem -LiteralPath $dest -Force)) { throw 'Снимок пустой — профиль не тронут.' }
Get-ChildItem -LiteralPath $Profile -Force | Remove-Item -Recurse -Force

# ротация снимков
Get-ChildItem -LiteralPath $Snapshots -Directory | Sort-Object Name -Descending |
    Select-Object -Skip $Keep | Remove-Item -Recurse -Force

Write-Host "Состояние входа сохранено: $dest" -ForegroundColor Green
Write-Host 'Профиль очищен. Сейчас откроется страница входа (визуально «вы вышли»).' -ForegroundColor Yellow

Start-Process -FilePath $Chrome -ArgumentList @(
    "--user-data-dir=$Profile",
    '--profile-directory=Default',
    "--app=$Url"
)

