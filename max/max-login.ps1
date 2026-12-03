<#
  Открывает MAX в изолированном профиле Chrome (первый вход / обычная работа).
  Профиль отдельный: чистка cookie в обычном Chrome его не задевает.
#>
param(
    [string]$Profile   = 'D:\raspisaniee\max\profile',
    [string]$Chrome    = 'C:\Program Files\Google\Chrome\Application\chrome.exe',
    [string]$Url       = 'https://web.max.ru'
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path $Chrome)) { throw "Chrome не найден: $Chrome" }
New-Item -ItemType Directory -Force -Path $Profile | Out-Null

Start-Process -FilePath $Chrome -ArgumentList @(
    "--user-data-dir=$Profile",
    '--profile-directory=Default',
    "--app=$Url"
)
Write-Host "Открыто окно MAX в профиле $Profile" -ForegroundColor Green

