<#
.SYNOPSIS
  Repeatable production deployment script for NEXVISION AI.
  Validates mandatory secrets, builds immutable images, runs migrations,
  starts services, and verifies readiness health.
#>
param(
  [string]$ComposeFile = "docker-compose.prod.yml",
  [string]$HealthUrl = "http://127.0.0.1:8080/api/v1/health/ready"
)

$ErrorActionPreference = "Stop"

$required = @("POSTGRES_PASSWORD", "REDIS_PASSWORD", "NEXVISION_MASTER_KEY", "SESSION_SECRET")
foreach ($var in $required) {
  if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($var))) {
    throw "Missing required production environment variable: $var"
  }
}

Write-Host "[1/4] Building immutable production images..."
docker compose -f $ComposeFile build
if ($LASTEXITCODE -ne 0) { throw "Docker build failed" }

Write-Host "[2/4] Starting database/redis & running Prisma migrations..."
docker compose -f $ComposeFile up -d --wait postgres redis
docker compose -f $ComposeFile run --rm migrate
if ($LASTEXITCODE -ne 0) { throw "Prisma migration failed" }

Write-Host "[3/4] Starting worker, API, and web ingress..."
docker compose -f $ComposeFile up -d --wait worker api web
if ($LASTEXITCODE -ne 0) { throw "Service startup failed" }

Write-Host "[4/4] Verifying readiness endpoint..."
$resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 15
if ($resp.StatusCode -ne 200) {
  throw "Readiness probe failed with HTTP $($resp.StatusCode)"
}
Write-Host "Deployment verified healthy (HTTP 200)."
