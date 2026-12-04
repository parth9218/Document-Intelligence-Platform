# Task 605: API Custom RAG Spans & Business Metrics

## 1. Goal

Instrument `apps/api` with manual OpenTelemetry spans and metrics (`@opentelemetry/api`) covering SSE connection concurrency, upload tenancy/cleanup counters, vector retrieval latency/hit counts, LLM streaming TTFT/token throughput, and citation grounding quality.

> **Reference**: See [observability-plan.md](file:///Users/parth/RAG/Document%20Intelligence%20Platform/docs/observability/observability-plan.md) Sections 1.2, 3.1, and Phased Execution Plan (Phase C).

---

## 2. Prerequisites & Dependencies

* Task 602 (API OTel SDK bootstrap)

---

## 3. Scope of Modifications

* `apps/api/src/telemetry/metrics.ts` (new — centralized meter & instrument definitions)
* `apps/api/src/controllers/documents.controller.ts` / `apps/api/src/services/document.service.ts`
* `apps/api/src/services/cleanup.service.ts`
* `apps/api/src/services/embedding.service.ts`
* `apps/api/src/services/search.service.ts`
* `apps/api/src/services/llm.service.ts`
* `apps/api/src/controllers/query.controller.ts`
* Unit tests in `apps/api/src/tests/`

---

## 4. Implementation Details

Create `apps/api/src/telemetry/metrics.ts` exporting a shared `Meter` (`docintel-api`) and the following instruments:

### 4.1 SSE & Upload Metrics
* `rag.sse.active_connections` (`UpDownCounter`, attribute `stream_type: 'progress' | 'query'`): increment on SSE stream open, decrement on `req.on('close')` / stream end (guarded so a single connection never double-decrements).
* `rag.upload.batch_requests_total` (`Counter`, attribute `outcome: 'accepted' | 'quota_exceeded' | 'concurrency_exceeded'`).
* `rag.upload.orphans_cleaned_total` (`Counter`, attribute `reason: 'expired' | 'sqs_delivery_failure'`) recorded in `CleanupService`.

### 4.2 Retrieval & LLM Generation Spans + Metrics
* **Query Embedding (`embedding.service.ts` / `search.service.ts`)**:
  * Wrap embedding call in span `rag.query.embed` and record `rag.query.embedding.duration_ms` (`Histogram`, attribute `provider: 'bedrock' | 'local'`).
* **Vector Search (`search.service.ts`)**:
  * Wrap `$queryRaw` cosine search in span `rag.query.vector_search`, record `rag.query.vector_search.duration_ms` (`Histogram`), and record `rag.query.vector_search.chunks_returned` (`Histogram`).
* **LLM Streaming (`llm.service.ts` / `query.controller.ts`)**:
  * Wrap LLM invocation in span `rag.llm.generate` (attributes: `provider`, `model`).
  * Record `rag.llm.ttft_ms` (`Histogram` — Time To First Token from invocation start to first streamed delta).
  * Record `rag.llm.stream_duration_ms` (`Histogram`) and `rag.llm.tokens_streamed_total` (`Counter`, attributes: `provider`, `model`).
* **Citation Grounding (`CitationValidator` in `llm.service.ts`)**:
  * Record `rag.citations.verified_total` (`Counter`) for valid `[n]` citations.
  * Record `rag.citations.stripped_hallucinated_total` (`Counter`) when out-of-range/hallucinated citation brackets are stripped.

### 4.3 PII Guard
Do **not** attach raw `session_token` cookies, user question text, or retrieved chunk text as span or metric attributes.

---

## 5. Acceptance Criteria & Verification

* `cd apps/api && npm run build` compiles cleanly with strict TypeScript types.
* Unit tests verify `CitationValidator` increments verified vs stripped citation counters accurately and all existing API tests pass (`OTEL_SDK_DISABLED=true npm test`).
