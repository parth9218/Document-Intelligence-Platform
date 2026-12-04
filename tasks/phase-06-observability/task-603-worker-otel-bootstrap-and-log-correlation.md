# Task 603: Worker OpenTelemetry Bootstrap & Python Log Correlation

## 1. Goal

Bootstrap the OpenTelemetry Python SDK in `apps/worker` to emit vendor-neutral OTLP **Traces, Metrics, and Logs**, auto-instrument `botocore` and `sqlalchemy`, and inject `trace_id`, `span_id`, and `trace_flags` into structured Python logs.

> **Reference**: See [observability-plan.md](file:///Users/parth/RAG/Document%20Intelligence%20Platform/docs/observability/observability-plan.md) Sections 1.1, 3.1, and Phased Execution Plan (Phase B).

---

## 2. Prerequisites & Dependencies

* Task 601 (local `otel-lgtm` / `OTEL_*` environment variables)

---

## 3. Scope of Modifications

* `apps/worker/requirements.txt` (and `apps/worker/requirements-local.txt` if used by unit tests)
* `apps/worker/app/telemetry/__init__.py` (new)
* `apps/worker/app/telemetry/otel.py` (new)
* `apps/worker/app/utils/logger.py`
* `apps/worker/main.py` (or worker entrypoint)

---

## 4. Implementation Details

### 4.1 Dependencies (`apps/worker/requirements.txt`)
Add OpenTelemetry Python packages:
* `opentelemetry-api`
* `opentelemetry-sdk`
* `opentelemetry-exporter-otlp-proto-grpc`
* `opentelemetry-instrumentation-botocore`
* `opentelemetry-instrumentation-sqlalchemy`
* `opentelemetry-instrumentation-logging`

### 4.2 SDK Bootstrap (`apps/worker/app/telemetry/otel.py`)
1. Implement `init_telemetry()` and `shutdown_telemetry()` functions:
   * Respect `OTEL_SDK_DISABLED=true` (skip exporter setup during offline unit tests or use no-op providers).
   * Build `Resource` from `OTEL_SERVICE_NAME` / `OTEL_RESOURCE_ATTRIBUTES` (defaulting `service.name` to `docintel-worker`).
   * Configure `TracerProvider` with `BatchSpanProcessor(OTLPSpanExporter())`.
   * Configure `MeterProvider` with `PeriodicExportingMetricReader(OTLPMetricExporter())`.
   * Configure `LoggerProvider` with `BatchLogRecordProcessor(OTLPLogExporter())` and attach OTel `LoggingHandler` to the root Python logger when OTLP logging is active.
   * Enable auto-instrumentation:
     * `BotocoreInstrumentor().instrument()` (covers S3, SQS, Bedrock calls)
     * `SQLAlchemyInstrumentor().instrument()` (covers Postgres ORM queries)
     * `LoggingInstrumentor().instrument(set_logging_format=False)` (injects `otelTraceID`, `otelSpanID`, `otelTraceFlags` onto `LogRecord`)
2. Call `init_telemetry()` at worker startup before SQS polling begins, and call `shutdown_telemetry()` in the existing `SIGINT`/`SIGTERM` graceful shutdown path.

### 4.3 Structured Log Correlation (`apps/worker/app/utils/logger.py`)
* Update `JsonFormatter.format()` to include `trace_id`, `span_id`, and `trace_flags` (mapping from `record.otelTraceID`, `record.otelSpanID`, `record.otelTraceFlags` when present and non-zero).
* Preserve local human-readable formatting when `PYTHON_ENV == "local"` and existing `extra` fields (`job_id`, `document_id`, `session_id`, `correlation_id`).
* **PII / Noise Guard**: Never log extracted PDF page text, raw chunk text, or embedding float arrays.

---

## 5. Acceptance Criteria & Verification

* `cd apps/worker && python -m unittest` passes all existing worker tests.
* Running the worker locally with `otel-lgtm` active exports `botocore` (S3/SQS/Bedrock) and `sqlalchemy` spans to Tempo and correlated `trace_id` JSON logs to Loki.
