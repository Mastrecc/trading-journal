param(
    [string]$ProjectDir = "E:\TradingJournal",
    [switch]$ForceBuild
)

$ErrorActionPreference = "Stop"
Set-Location $ProjectDir

$nextBuildId = Join-Path $ProjectDir ".next\BUILD_ID"

if ($ForceBuild -or -not (Test-Path $nextBuildId)) {
    Write-Host "Compilando build de produccion..." -ForegroundColor Cyan
    npm run build
    if ($LASTEXITCODE -ne 0) {
        throw "Error al compilar la build de produccion."
    }
}

Write-Host "Iniciando Trading Journal en modo produccion: http://localhost:3000" -ForegroundColor Green
npm run start
