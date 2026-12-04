# OpenTelemetry Observability Implementation Plan

## Goal Description

Implement vendor-neutral, end-to-end observability across the **AI Document Intelligence Platform** (`apps/api` Node.js/Express and `apps/worker` Python 3.11) using the **OpenTelemetry (OTel)** standard for **Logs, Metrics, and Traces**, aligned with [overview.md](file:///Users/parth/RAG/Document%20Intelligence%20Platform/docs-site/docs/observability/overview.md).

Because this is a polyglot, event-driven RAG system running on **EKS Auto Mode** with **Browser → S3 Presigned POST → SQS → Worker** ingestion and **SSE streaming Q&A**, the architecture uses:
- **Applications (`apps/api`, `apps/worker`)**: 100% vendor-neutral OTel SDKs emitting standard **OTLP** (no AWS X-Ray SDK or CloudWatch SDK in app code).
- **Cloud Telemetry Backend (EKS `dev`/`stg`/`prod`)**: **`amazon-cloudwatch-observability` EKS Add-on** (v8.0.0+), which runs an embedded OTel Collector pipeline inside the `cloudwatch-agent` DaemonSet (`cloudwatch-agent.amazon-cloudwatch:4317` / `:4318`) and routes OTLP **Logs, Metrics, and Traces** directly to CloudWatch Logs, CloudWatch Metrics (PromQL-queryable), and AWS X-Ray — ensuring telemetry persists even if EKS pods or the cluster are torn down.
- **Local Telemetry Backend (`local`)**: **Grafana LGTM** (`grafana/otel-lgtm` all-in-one Docker container: Grafana + Loki + Prometheus + Tempo) for zero-cost, offline telemetry testing, mirroring our local `Localstack` + `pgvector` + `Ollama` parity pattern.

---

## 1. Application-Specific Telemetry Signals

### 1.1 Relevant Logs (Structured & Correlated)

Both services already emit structured JSON logs in non-local environments (`winston` in `apps/api/src/utils/logger.ts`, `JsonFormatter` in `apps/worker/app/utils/logger.py`). With OTel, every log record is enriched with `trace_id`, `span_id`, and `trace_flags` from the active OTel context.

| Service | Relevant Log Events | Required Attributes | Explicitly Excluded (PII / Noise) |
| :--- | :--- | :--- | :--- |
| **API** | HTTP request completion (`requestLogger`), Auth/HMAC failures, Batch upload init & quota/concurrency rejections (`400`/`429`), Confirm-upload idempotent hits, SSE connect/disconnect (`PG LISTEN`), Cleanup daemon expirations (`expired` / `sqs_delivery_failure`), Bedrock/DB errors | `trace_id`, `span_id`, `session_id`, `document_id`, `status_code`, `duration_ms`, `error_code` | Raw `session_token` cookies, query prompt text, retrieved chunk content, `/health` probe noise |
| **Worker** | SQS message receipt & key parse, Job state transitions (`downloading` → `validating` → `extracting` → `chunking` → `embedding` → `completed`), Checkpoint resume (`resume_batch_index`), Bedrock `ThrottlingException` retries, `PermanentFailure` / `TransientFailure`, DLQ bridge markings | `trace_id`, `span_id`, `session_id`, `document_id`, `worker_id`, `stage`, `batch_idx`, `error_code` | Extracted PDF page text, raw chunk text, embedding float arrays |

**Transport Strategy**: Export logs via **OTel Logs SDK (OTLP)** to `cloudwatch-agent` in EKS (or `otel-lgtm` locally), while keeping local `stdout` console formatting in `local` mode. On EKS Auto Mode, shipping application logs via OTLP guarantees `trace_id`/`span_id` correlation in CloudWatch Logs and local Loki, while the `amazon-cloudwatch-observability` add-on's Fluent Bit automatically handles EKS Auto Mode systemd/dataplane logs.

---

### 1.2 Relevant Metrics (Operational + RAG/LLM Business SLIs)

#### API Service (`apps/api`)
- **HTTP & SSE Golden Signals (RED)**:
  - `http.server.request.duration` (Histogram — auto-instrumented by route, method, status).
  - `rag.sse.active_connections` (UpDownCounter, tagged by `stream_type: progress | query`) — tracks concurrent open SSE streams.
- **Upload & Tenancy**:
  - `rag.upload.batch_requests_total` (Counter, tagged by `outcome: accepted | quota_exceeded | concurrency_exceeded`).
  - `rag.upload.orphans_cleaned_total` (Counter, tagged by `reason: expired | sqs_delivery_failure`).
- **Retrieval & LLM Generation**:
  - `rag.query.embedding.duration_ms` (Histogram, tagged by `provider: bedrock | local`).
  - `rag.query.vector_search.duration_ms` (Histogram) & `rag.query.vector_search.chunks_returned` (Histogram — catches 0-hit queries / threshold drift).
  - `rag.llm.ttft_ms` (Histogram — **Time To First Token** from Bedrock Claude invocation to first streamed delta).
  - `rag.llm.stream_duration_ms` (Histogram) & `rag.llm.tokens_streamed_total` (Counter, tagged by `provider`, `model`).
  - `rag.citations.verified_total` vs `rag.citations.stripped_hallucinated_total` (Counters — measures grounding quality in `CitationValidator`).

#### Worker Service (`apps/worker`)
- **Ingestion Pipeline Stage Latencies**:
  - `rag.worker.job.duration_ms` (Histogram, tagged by `status: completed | permanent_failure | transient_failure`).
  - `rag.worker.stage.duration_ms` (Histogram, tagged by `stage: downloading | validating | extracting | chunking | embedding | db_upsert`).
- **Throughput & Checkpointing**:
  - `rag.worker.document.pages_total` & `rag.worker.document.chunks_total` (Histograms).
  - `rag.worker.checkpoint_resumes_total` (Counter — tracks how often pods crash/restart mid-document).
- **Bedrock & SQS Health**:
  - `rag.worker.bedrock.throttle_retries_total` (Counter — tracks `ThrottlingException` / `ServiceUnavailableException` backoff pressure).
  - `rag.worker.sqs.messages_processed_total` (Counter, tagged by `outcome: success | permanent_failure | transient_failure | dlq`).

---

### 1.3 Relevant Traces (Distributed Spans & S3 Metadata Correlation)

#### Zero-DB, Race-Free S3 → SQS Correlation
In `apps/api/src/services/s3.service.ts`, `POST /api/documents` generates S3 Presigned POST policies. In `apps/frontend/src/lib/s3-uploader.ts`, the browser automatically appends all `uploadFields` to `FormData`. Meanwhile, `apps/worker/app/services/storage_service.py` already calls `s3_client.head_object(...)` before downloading.

- **Mechanism**:
  1. During `POST /api/documents`, `apps/api` injects the active W3C `traceparent` into S3 Presigned POST `Fields` and `Conditions` as `x-amz-meta-traceparent`.
  2. Browser uploads directly to S3 with `x-amz-meta-traceparent` persisted on the S3 object.
  3. Worker calls `head_object` during `storage.download_file`, reads `Metadata["traceparent"]`, and attaches an **OTel Span Link** (`span.add_link(...)`) to the active `worker.process_job` span.
- **Why this is superior**: Zero database schema changes, zero frontend code changes, and completely immune to the `confirm-upload` race condition.

```mermaid
sequenceDiagram
    participant Browser
    participant API as Express API (OTel Node SDK)
    participant S3 as Amazon S3 (Object Metadata)
    participant SQS as Amazon SQS
    participant Worker as Python Worker (OTel Python SDK)
    participant Bedrock as AWS Bedrock (Titan / Claude)

    Browser->>API: POST /api/documents (active traceparent)
    API-->>Browser: Presigned POST fields (includes x-amz-meta-traceparent)
    Browser->>S3: Multipart POST (persists x-amz-meta-traceparent on object)
    S3->>SQS: s3:ObjectCreated:* notification
    Worker->>SQS: ReceiveMessage
    Worker->>S3: head_object (reads Metadata.traceparent)
    Note over Worker: Attaches OTel Span Link to API upload trace
    Worker->>S3: GetObject (download PDF)
    Worker->>Worker: PyMuPDF extract + Paragraph chunk
    Worker->>Bedrock: Titan Embeddings V2 (batch of 50)
```

---

## 2. Telemetry Backend Evaluation & Decision

| Dimension | Option A: AWS Native via `amazon-cloudwatch-observability` Add-on | Option B: In-Cluster LGTM (Prometheus + Tempo + Loki + Grafana) | Option C: AWS Managed Prometheus / Grafana / OpenSearch |
| :--- | :--- | :--- | :--- |
| **Persistence & Durability** | **Serverless & Durable** — survives pod restarts and `infra-destroy.yml` cluster teardowns | **Ephemeral unless backed by EBS/S3** — loses history if cluster/pods are destroyed | Durable, managed by AWS |
| **Native OTLP Support** | **Yes (Native)** — Add-on v8.0.0+ exposes OTLP `4317`/`4318` on `cloudwatch-agent` and ingests natively to CW Logs, CW Metrics (PromQL), and X-Ray | **Yes (Native)** | AMP/OpenSearch require extra collectors/Data Prepper; AMG adds per-user licensing |
| **EKS Auto Mode Fit** | **Turnkey** — AWS-managed EKS Add-on, automatically captures Container Insights + Auto Mode systemd logs | Requires manual Helm/EBS management | Heavy setup & fixed monthly cost |
| **Cost Profile (Portfolio / Dev / Stg / Prod)** | **Lowest for low-to-moderate traffic** (AWS Free Tier: 5 GB CW Logs, 100k X-Ray traces/mo, 10 custom metrics; $0 idle compute) | Runs 24/7 compute + EBS volumes in EKS even when idle | Highest fixed monthly cost |
| **Local Dev Parity** | Cannot run CloudWatch/X-Ray offline in Docker | **Runs in 1 Docker container (`grafana/otel-lgtm`)** | Cannot run offline |

**Chosen Architecture: Backend-Swappable OTLP (`amazon-cloudwatch-observability` Add-on in Cloud + Grafana LGTM Locally)**
- **Cloud (`dev`/`stg`/`prod`)**: Enable the `amazon-cloudwatch-observability` EKS Add-on with EKS Pod Identity. Pods export OTLP directly to `http://cloudwatch-agent.amazon-cloudwatch:4317` — zero custom collector Helm charts, zero `sigv4auth` YAML, durable telemetry across cluster teardowns.
- **Local (`local`)**: Docker Compose runs **`grafana/otel-lgtm`** so developers can visually inspect Traces (Tempo), Logs (Loki), and Metrics (Prometheus) in Grafana (`http://localhost:3001`) offline, matching our `Localstack` / `pgvector` / `Ollama` local parity pattern.
- **Zero Code Coupling**: Both environments use the exact same OTLP instrumentation in `apps/api` and `apps/worker`; only `OTEL_EXPORTER_OTLP_ENDPOINT` changes.

---

## 3. Code & Infrastructure Implementation Strategy

### 3.1 Instrumentation Approach: Hybrid (Auto + Manual)

| Layer | Approach | Libraries / APIs |
| :--- | :--- | :--- |
| **API (`apps/api`)** | **Auto-instrumentation** | `@opentelemetry/sdk-node`, `@opentelemetry/auto-instrumentations-node` (`http`, `express`, `pg`, `@aws-sdk/client-*`), `@prisma/instrumentation`, `@opentelemetry/instrumentation-winston` |
| **API (`apps/api`)** | **Manual OTel API** | `@opentelemetry/api` (`trace`, `metrics`) in `SearchService`, `LlmService` (`CitationValidator`, TTFT), `S3Service` (inject `x-amz-meta-traceparent`), and `CleanupService` |
| **Worker (`apps/worker`)** | **Auto-instrumentation** | `opentelemetry-distro`, `opentelemetry-exporter-otlp`, `opentelemetry-instrumentation-botocore` (S3, SQS, Bedrock), `opentelemetry-instrumentation-sqlalchemy`, `opentelemetry-instrumentation-logging` |
| **Worker (`apps/worker`)** | **Manual OTel API** | `opentelemetry-api` in `JobHandler` / `DocumentService` (extract `x-amz-meta-traceparent` for Span Link, stage spans + histograms), `BedrockEmbeddingProvider` (throttle counter) |

### 3.2 Infrastructure Strategy (EKS Auto Mode + Terraform + Helm)

1. **EKS Add-on & Pod Identity (Terraform AWS Module)**:
   - Enable `amazon-cloudwatch-observability` in `infra/terraform/aws/modules/eks/main.tf` `addons` block.
   - Add EKS Pod Identity Association in `infra/terraform/aws/modules/eks/iam.tf` binding `amazon-cloudwatch/cloudwatch-agent` ServiceAccount to `CloudWatchAgentServerPolicy` + `AWSXrayWriteOnlyAccess`.
2. **CloudWatch Dashboard (Terraform)**:
   - Provision an `aws_cloudwatch_dashboard` in Terraform visualizing API RED metrics, LLM TTFT p95/p99, Citation hallucination rate, Worker stage latencies, and Bedrock throttling.
3. **Application Helm Charts (`infra/k8s/helm/api` & `worker`)**:
   - Inject `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT=http://cloudwatch-agent.amazon-cloudwatch:4317`, `OTEL_EXPORTER_OTLP_PROTOCOL=grpc`, and `OTEL_RESOURCE_ATTRIBUTES=deployment.environment={{ .Values.environment }}`.

---

## Phased Execution Plan

1. **Phase A: Local LGTM & EKS CloudWatch Observability Add-on**:
   - Add `grafana/otel-lgtm` service to local Docker setup for offline testing.
   - Enable `amazon-cloudwatch-observability` add-on + Pod Identity in `infra/terraform/aws/modules/eks/`.
   - Wire `OTEL_*` env vars in `infra/k8s/helm/api` and `infra/k8s/helm/worker`.
2. **Phase B: API & Worker Auto-Instrumentation + Log Correlation**:
   - Bootstrap `@opentelemetry/sdk-node` in `apps/api` (`src/telemetry/tracing.ts`) with Winston `trace_id`/`span_id` injection and OTLP log/trace/metric export.
   - Bootstrap `opentelemetry-sdk` in `apps/worker` (`app/telemetry/otel.py`) with `botocore`, `sqlalchemy`, and `logging` instrumentation.
3. **Phase C: Custom RAG/Ingestion Spans, Metrics & S3 Metadata Span Links**:
   - Inject `x-amz-meta-traceparent` in `S3Service.generatePresignedPost` and extract it in `S3StorageProvider.download_file` to create OTel Span Links.
   - Add custom meters & spans for `SearchService`, `LlmService` (TTFT, tokens, `CitationValidator`), `DocumentService` stages, and `BedrockEmbeddingProvider` throttles.
4. **Phase D: CloudWatch Dashboard & Verification**:
   - Provision Terraform `aws_cloudwatch_dashboard` and verify end-to-end telemetry both locally (Grafana LGTM) and in `dev` EKS (CloudWatch + X-Ray).

---

## Verification Plan

### Automated Tests
- **API Unit & Integration Tests** (`cd apps/api && npm test`): Verify `OTEL_SDK_DISABLED=true` in test mode keeps all existing tests green, plus unit tests for `S3Service` `x-amz-meta-traceparent` field injection and `CitationValidator` telemetry attributes.
- **Worker Unit & Integration Tests** (`cd apps/worker && pytest`): Verify `InMemorySpanExporter` / `InMemoryMetricReader` captures `worker.process_job` spans, Span Links from `head_object` metadata, and `rag.worker.stage.duration_ms` histograms.
- **Terraform & Helm Validation**: `terraform validate` in `infra/terraform/aws` and `infra/terraform/k8s`, plus `helm lint` / `helm template` on `api` and `worker` charts.

### Manual Verification
1. **Local Parity**: Boot `grafana/otel-lgtm` container alongside `apps/api` and `apps/worker`, upload a PDF, run a RAG query, and inspect Tempo (Span Link between upload & worker), Loki (`trace_id` log jump), and Prometheus (`rag_llm_ttft_ms`) in Grafana (`http://localhost:3001`).
2. **Cloud (`dev`)**: Deploy to `dev` EKS and verify traces in AWS X-Ray, correlated JSON logs in CloudWatch Logs, and custom metrics + dashboard in CloudWatch.
