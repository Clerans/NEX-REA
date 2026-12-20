<#
.SYNOPSIS
  Creates a compressed PostgreSQL logical backup with SHA-256 integrity checksum
  and retention enforcement. Never stores credentials in the script or repository.
#>
param(
  [string]$ContainerName = $(if ($env:POSTGRES_CONTAINER) { $env:POSTGRES_CONTAINER } else { "nexvisionai-postgres-1" }),
  [string]$DatabaseName = $(if ($env:PGDATABASE) { $env:PGDATABASE } else { "nexvision_ai" }),
  [string]$DatabaseUser = $(if ($env:PGUSER) { $env:PGUSER } else { "nexvision" }),
  [string]$BackupDir = $(if ($env:BACKUP_DIR) { $env:BACKUP_DIR } else { "./backups/postgres" }),
  [int]$RetentionDays = 14
)

$ErrorActionPreference = "Stop"

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$timestamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
$dumpFile = Join-Path $BackupDir "${DatabaseName}_${timestamp}.dump"
$checksumFile = "${dumpFile}.sha256"
$metaFile = "${dumpFile}.meta.json"

$sw = [System.Diagnostics.Stopwatch]::StartNew()
docker exec $ContainerName pg_dump -U $DatabaseUser -d $DatabaseName -Fc -Z 6 -f "/tmp/nexvision_backup.dump"
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed with exit code $LASTEXITCODE" }

docker cp "${ContainerName}:/tmp/nexvision_backup.dump" $dumpFile
docker exec $ContainerName rm -f "/tmp/nexvision_backup.dump"
$sw.Stop()

$hash = (Get-FileHash -Path $dumpFile -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $(Split-Path -Leaf $dumpFile)" | Out-File -FilePath $checksumFile -Encoding utf8

$meta = [ordered]@{
  database = $DatabaseName
  createdAtUtc = (Get-Date).ToUniversalTime().ToString("o")
  file = (Split-Path -Leaf $dumpFile)
  sizeBytes = (Get-Item $dumpFile).Length
  sha256 = $hash
  durationMs = [math]::Round($sw.Elapsed.TotalMilliseconds, 2)
}
$meta | ConvertTo-Json | Out-File -FilePath $metaFile -Encoding utf8

# Enforce retention policy
$cutoff = (Get-Date).AddDays(-$RetentionDays)
Get-ChildItem -Path $BackupDir -File | Where-Object { $_.LastWriteTime -lt $cutoff } | Remove-Item -Force

Write-Output ($meta | ConvertTo-Json -Compress)
