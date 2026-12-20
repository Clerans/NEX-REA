# NEXVISION AI — Phase 7 / Stage 7: Metrics Catalog

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Module:** `packages/observability/src/metrics.ts`  
**Exposition Endpoint:** `GET /api/v1/admin/observability/metrics` (`text/plain; version=0.0.4`, protected by `platform.dashboard.read`)  

## 1. Registered Metrics & Cardinality Guard
`MetricsRegistry.sanitizeLabels` automatically strips `userId`, `user_id`, `organizationId`, `organization_id`, `workspaceId`, `workspace_id`, `rawUrl`, and `email`, and caps series at `500` per metric:
- `nexvision_http_requests_in_flight` (Counter/Gauge): Active in-flight HTTP requests.
- `nexvision_http_requests_total` (Counter, labels: `method`, `status_class`): Total HTTP requests by method and status class (`2xx`, `4xx`, `5xx`).
- `nexvision_http_request_duration_ms` (Histogram, labels: `method`, `status_class`, buckets: `5..10000` ms): HTTP request duration distribution.
