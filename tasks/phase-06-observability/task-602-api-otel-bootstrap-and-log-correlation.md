# Task 602: API OpenTelemetry Bootstrap & Winston Log Correlation

## 1. Goal

Bootstrap the OpenTelemetry Node.js SDK in `apps/api` to emit vendor-neutral OTLP **Traces, Metrics, and Logs**, and correlate all structured `winston` logs with active `trace_id`, `span_id`, and `trace_flags`.

> **Reference**: See [observability-plan.md](file:///Users/parth/RAG/Document%20Intelligence%20Platform/docs/observability/observability-plan.md) Sections 1.1, 3.1, and Phased Execution Plan (Phase B).

---

## 2. Prerequisites & Dependencies

* Task 601 (local `otel-lgtm` / `OTEL_*` environment variables)

---

## 3. Scope of Modifications

* `apps/api/package.json`
* `apps/api/src/telemetry/tracing.ts` (new)
* `apps/api/src/index.ts`
* `apps/api/src/utils/logger.ts`
* `apps/api/src/config/index.ts` (if env config flags are centralized)

---

## 4. Implementation Details

### 4.1 Dependencies (`apps/api/package.json`)
Install OpenTelemetry Node.js SDK, OTLP gRPC exporters, and auto-instrumentations:
* `@opentelemetry/api`
* `@opentelemetry/api-logs`
* `@opentelemetry/sdk-node`
* `@opentelemetry/sdk-logs`
* `@opentelemetry/auto-instrumentations-node`
* `@prisma/instrumentation`
* `@opentelemetry/instrumentation-winston`
* `@opentelemetry/exporter-trace-otlp-grpc`
* `@opentelemetry/exporter-metrics-otlp-grpc`
* `@opentelemetry/exporter-logs-otlp-grpc`
* `@opentelemetry/resources`
* `@opentelemetry/semantic-conventions`

### 4.2 SDK Bootstrap (`apps/api/src/telemetry/tracing.ts`)
1. Import and initialize `NodeSDK` **before** Express, Prisma, `pg`, or AWS SDK modules are loaded (import `./telemetry/tracing` as the first line of `apps/api/src/index.ts`).
2. Respect `OTEL_SDK_DISABLED=true` (used in Jest unit/integration tests) by returning early without starting exporters.
3. Configure `OTLPTraceExporter`, `PeriodicExportingMetricReader` + `OTLPMetricExporter`, and `BatchLogRecordProcessor` + `OTLPLogExporter` targeting `OTEL_EXPORTER_OTLP_ENDPOINT` via gRPC.
4. Register instrumentations:
   * `getNodeAutoInstrumentations()` covering `http`, `express`, `pg`, and `@aws-sdk/client-*`:
     * Configure `@opentelemetry/instrumentation-http` `ignoreIncomingRequestHook` to skip `/health` probe noise.
   * `new PrismaInstrumentation()`
   * `new WinstonInstrumentation()` (injects `trace_id`, `span_id`, `trace_flags` into Winston log metadata and forwards log records to the OTel LoggerProvider).
5. Register `SIGTERM` / `SIGINT` graceful shutdown hooks to call `sdk.shutdown()` so buffered spans/metrics/logs flush before process exit.

### 4.3 Winston Logger Correlation (`apps/api/src/utils/logger.ts`)
* Preserve the existing public `logger` facade (`debug`, `info`, `warn`, `error`) and local `devFormat` vs non-local `jsonFormat` console behavior.
* Ensure `@opentelemetry/instrumentation-winston` enriches `jsonFormat` output with `trace_id`, `span_id`, and `trace_flags` when an active span exists, and forwards logs via OTLP when `NODE_ENV !== 'local'` (or when OTLP is enabled).
* **PII / Noise Guard**: Never log raw `session_token` cookies, query prompt text, or retrieved chunk content.

---

## 5. Acceptance Criteria & Verification

* `cd apps/api && npm run build` compiles with zero TypeScript errors (strict typing maintained, no `any`).
* `cd apps/api && OTEL_SDK_DISABLED=true npm test` passes all existing API unit/integration tests.
* Starting the API locally with `otel-lgtm` running emits HTTP, Express, Prisma, `pg`, and AWS SDK spans to Tempo and correlated `trace_id` logs to Loki.
