# Task 607: CloudWatch Dashboard & End-to-End Telemetry Verification

## 1. Goal

Provision an `aws_cloudwatch_dashboard` in Terraform to visualize key platform and RAG/LLM SLIs, and verify end-to-end telemetry across both local Grafana LGTM and `dev` EKS (CloudWatch Logs, CloudWatch Metrics, and AWS X-Ray).

> **Reference**: See [observability-plan.md](file:///Users/parth/RAG/Document%20Intelligence%20Platform/docs/observability/observability-plan.md) Section 3.2, Phased Execution Plan (Phase D), and Verification Plan.

---

## 2. Prerequisites & Dependencies

* Tasks 601–606 completed

---

## 3. Scope of Modifications

* `infra/terraform/aws/modules/observability/main.tf` (or `infra/terraform/aws/modules/core/`)
* `infra/terraform/aws/modules/observability/variables.tf`
* `infra/terraform/aws/modules/observability/outputs.tf`
* `infra/terraform/aws/modules/core/main.tf` (wire observability module if created)

---

## 4. Implementation Details

### 4.1 Terraform CloudWatch Dashboard (`aws_cloudwatch_dashboard`)
Create a dashboard named `${var.project_name}-${var.environment}-observability` with widgets covering:
1. **API Golden Signals (RED)**: Request rate, error rate (4xx/5xx), latency percentiles (`http.server.request.duration`), and active SSE connections (`rag.sse.active_connections`).
2. **RAG & LLM Quality**:
   * `rag.llm.ttft_ms` (p50 / p95 / p99) and `rag.llm.stream_duration_ms`.
   * `rag.citations.verified_total` vs `rag.citations.stripped_hallucinated_total` (grounding / hallucination rate).
   * `rag.query.vector_search.duration_ms` and `rag.query.vector_search.chunks_returned`.
3. **Ingestion & Worker Health**:
   * `rag.worker.stage.duration_ms` broken down by `stage`.
   * `rag.worker.sqs.messages_processed_total` by `outcome` and `rag.worker.checkpoint_resumes_total`.
   * `rag.worker.bedrock.throttle_retries_total`.

---

## 5. Verification Checklist

### 5.1 Automated Checks
* `cd apps/api && OTEL_SDK_DISABLED=true npm test` — all API tests pass.
* `cd apps/worker && python -m unittest` — all worker unit tests pass (including `InMemorySpanExporter` / `InMemoryMetricReader` checks).
* `terraform fmt -check` and `terraform validate` in `infra/terraform/aws` and `infra/terraform/k8s`.
* `helm lint` and `helm template` on `infra/k8s/helm/api` and `infra/k8s/helm/worker`.

### 5.2 Manual End-to-End Parity Verification
1. **Local (`grafana/otel-lgtm`)**:
   * Boot `docker compose up -d` (including `otel-lgtm`), run `apps/api` and `apps/worker` pointing at `http://localhost:4317`.
   * Upload a PDF and execute a RAG Q&A query.
   * Open Grafana (`http://localhost:3001`) and confirm:
     * **Tempo**: Worker `worker.process_job` trace links back to API `POST /api/documents` trace via Span Link.
     * **Loki**: Structured logs contain `trace_id` and jump directly to Tempo traces.
     * **Prometheus**: Custom metrics (`rag_llm_ttft_ms`, `rag_worker_stage_duration_ms`, etc.) are populated.
2. **Cloud (`dev` EKS)**:
   * Deploy to `dev` EKS and verify traces in **AWS X-Ray**, correlated JSON logs in **CloudWatch Logs**, and populated widgets in the provisioned **CloudWatch Dashboard**.
