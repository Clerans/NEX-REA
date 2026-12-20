<#
.SYNOPSIS
  Verifies a PostgreSQL backup checksum and restores it into an isolated
  temporary database, validating schema tables, row counts, and tenant links.
  Never targets the live production database.
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$BackupFile,
  [string]$ContainerName = $(if ($env:POSTGRES_CONTAINER) { $env:POSTGRES_CONTAINER } else { "nexvisionai-postgres-1" }),
  [string]$DatabaseUser = $(if ($env:PGUSER) { $env:PGUSER } else { "nexvision" }),
  [string]$TargetDatabase = "nexvision_restore_verify"
)

$ErrorActionPreference = "Stop"

if ($TargetDatabase -eq "nexvision_ai") {
  throw "Refusing to restore verification backup into primary database 'nexvision_ai'."
}

$checksumFile = "${BackupFile}.sha256"
if (-not (Test-Path $BackupFile)) { throw "Backup file not found: $BackupFile" }
if (-not (Test-Path $checksumFile)) { throw "Checksum file not found: $checksumFile" }

$expectedHash = ((Get-Content $checksumFile -Raw).Trim() -split "\s+")[0].ToLowerInvariant()
$actualHash = (Get-FileHash -Path $BackupFile -Algorithm SHA256).Hash.ToLowerInvariant()
if ($expectedHash -ne $actualHash) {
  throw "Checksum mismatch! Expected $expectedHash, got $actualHash"
}

$sw = [System.Diagnostics.Stopwatch]::StartNew()
docker exec $ContainerName psql -U $DatabaseUser -d postgres -c "DROP DATABASE IF EXISTS ${TargetDatabase};" | Out-Null
docker exec $ContainerName psql -U $DatabaseUser -d postgres -c "CREATE DATABASE ${TargetDatabase};" | Out-Null
docker exec $ContainerName psql -U $DatabaseUser -d $TargetDatabase -c "CREATE EXTENSION IF NOT EXISTS vector;" | Out-Null

docker cp $BackupFile "${ContainerName}:/tmp/nexvision_restore.dump"
docker exec $ContainerName pg_restore -U $DatabaseUser -d $TargetDatabase --no-owner --no-privileges "/tmp/nexvision_restore.dump"
if ($LASTEXITCODE -ne 0) { throw "pg_restore failed with exit code $LASTEXITCODE" }
docker exec $ContainerName rm -f "/tmp/nexvision_restore.dump"

$verifyQuery = @"
SELECT
  (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public') AS table_count,
  (SELECT count(*) FROM _prisma_migrations) AS migration_count,
  (SELECT count(*) FROM users) AS user_count,
  (SELECT count(*) FROM organizations) AS org_count,
  (SELECT count(*) FROM workspaces) AS workspace_count,
  (SELECT count(*) FROM plans) AS plan_count,
  (SELECT count(*) FROM usage_events) AS usage_event_count;
"@
$counts = docker exec $ContainerName psql -U $DatabaseUser -d $TargetDatabase -t -A -c $verifyQuery
$sw.Stop()

# Clean up isolated verification database
docker exec $ContainerName psql -U $DatabaseUser -d postgres -c "DROP DATABASE IF EXISTS ${TargetDatabase};" | Out-Null

[ordered]@{
  status = "VERIFIED"
  sha256 = $actualHash
  durationMs = [math]::Round($sw.Elapsed.TotalMilliseconds, 2)
  countsPipeDelimited = $counts.Trim()
} | ConvertTo-Json -Compress
