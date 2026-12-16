param(
    [string]$ProjectDir = "E:\TradingJournal",
    [string]$BackupRoot = "E:\Backups\TradingJournal",
    [int]$KeepLast = 30
)

$ErrorActionPreference = "Stop"

$timestamp = Get-Date -Format "yyyy-MM-dd_HH-mm"
$tempDir = Join-Path $env:TEMP "tj_backup_$timestamp"
$dbSource = Join-Path $ProjectDir "data\journal.db"
$uploadsSource = Join-Path $ProjectDir "public\uploads"
$envSource = Join-Path $ProjectDir ".env.local"

New-Item -ItemType Directory -Force -Path $BackupRoot | Out-Null
New-Item -ItemType Directory -Force -Path $tempDir | Out-Null

try {
    # 1. Respaldo consistente de SQLite (soporta modo WAL sin corromper datos)
    if (Test-Path $dbSource) {
        $dbTempTarget = Join-Path $tempDir "journal.db"
        $sqliteExe = Get-Command sqlite3 -ErrorAction SilentlyContinue

        if ($sqliteExe) {
            & sqlite3 $dbSource ".backup '$($dbTempTarget -replace '\\', '/')'"
        }
        else {
            # Fallback usando Node / better-sqlite3 si sqlite3 CLI no esta en PATH
            $nodeCmd = "const Database = require('better-sqlite3'); const db = new Database(process.argv[1], { readonly: true }); db.backup(process.argv[2]).then(() => { db.close(); process.exit(0); }).catch((e) => { console.error(e); process.exit(1); });"
            node -e $nodeCmd $dbSource $dbTempTarget
        }
    }
    else {
        Write-Warning "No se encontro $dbSource"
    }

    # 2. Copiar capturas de pantalla si existen
    if (Test-Path $uploadsSource) {
        Copy-Item -Path $uploadsSource -Destination (Join-Path $tempDir "uploads") -Recurse -Force
    }

    # 3. Copiar .env.local dentro del ZIP local privado (nunca subir este ZIP a repositorios publicos)
    if (Test-Path $envSource) {
        Copy-Item -Path $envSource -Destination (Join-Path $tempDir ".env.local.bak") -Force
    }

    # 4. Comprimir en ZIP con fecha y hora
    $zipPath = Join-Path $BackupRoot "TradingJournal_$timestamp.zip"
    Compress-Archive -Path (Join-Path $tempDir "*") -DestinationPath $zipPath -Force

    # 5. Rotacion automatica: conservar los ultimos $KeepLast respaldos
    Get-ChildItem -Path $BackupRoot -Filter "TradingJournal_*.zip" |
        Sort-Object LastWriteTime -Descending |
        Select-Object -Skip $KeepLast |
        Remove-Item -Force

    Write-Host "Respaldo completado en: $zipPath" -ForegroundColor Green
}
finally {
    if (Test-Path $tempDir) {
        Remove-Item -Path $tempDir -Recurse -Force
    }
}
