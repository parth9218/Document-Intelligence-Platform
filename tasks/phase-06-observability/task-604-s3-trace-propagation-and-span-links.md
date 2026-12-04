# Task 604: S3 Metadata Trace Propagation & Worker Span Links

## 1. Goal

Connect the asynchronous **Browser → S3 Presigned POST → SQS → Python Worker** ingestion boundary in distributed traces without modifying the database schema or frontend code, by propagating W3C `traceparent` via S3 object metadata (`x-amz-meta-traceparent`) and attaching an OTel Span Link in the worker.

> **Reference**: See [observability-plan.md](file:///Users/parth/RAG/Document%20Intelligence%20Platform/docs/observability/observability-plan.md) Section 1.3 and Phased Execution Plan (Phase C).

---

## 2. Prerequisites & Dependencies

* Task 602 (API OTel SDK bootstrap)
* Task 603 (Worker OTel SDK bootstrap)

---

## 3. Scope of Modifications

* `apps/api/src/services/s3.service.ts`
* `apps/worker/app/services/storage_service.py`
* `apps/worker/app/handlers/job_handler.py` (or `apps/worker/app/services/document_service.py` where `worker.process_job` span is created)
* Unit tests in `apps/api/src/tests/` and `apps/worker/tests/`

---

## 4. Implementation Details

### 4.1 API Side — Inject `x-amz-meta-traceparent` (`apps/api/src/services/s3.service.ts`)
In `S3Service.generatePresignedPost(s3Key, mimeType, expiresInSeconds)`:
1. Use `@opentelemetry/api` (`propagation.inject(context.active(), carrier)`) to extract the active W3C `traceparent` (if a valid active span exists).
2. When `traceparent` is present:
   * Add `['eq', '$x-amz-meta-traceparent', traceparent]` to `Conditions`.
   * Add `'x-amz-meta-traceparent': traceparent` to `Fields`.
3. Because `apps/frontend/src/lib/s3-uploader.ts` already appends all `uploadFields` entries into `FormData`, the browser automatically persists `x-amz-meta-traceparent` on the S3 object with zero frontend changes.
4. When no active span exists (e.g., `OTEL_SDK_DISABLED=true` in tests), omit `x-amz-meta-traceparent` so existing presigned POST behavior is unchanged.

### 4.2 Worker Side — Extract `traceparent` & Attach Span Link
1. **`apps/worker/app/services/storage_service.py`**:
   * `S3StorageProvider.download_file()` already calls `self.s3_client.head_object(self.bucket, remote_path)`.
   * Read `metadata.get("Metadata", {}).get("traceparent")` (case-insensitive check for `traceparent` in `Metadata` dict).
   * Extract the parent `Context` using `TraceContextTextMapPropagator().extract({"traceparent": traceparent})` and either return it or attach a `Link` to the current/passed span.
2. **`apps/worker/app/handlers/job_handler.py` / `document_service.py`**:
   * Wrap job execution in a root `worker.process_job` span (with `document_id`, `session_id`, `worker_id` attributes).
   * When `download_file` retrieves `Metadata["traceparent"]`, attach an OTel Span Link (`span.add_link(span_context)` or pass `links=[Link(span_context)]` when starting the span / child span) linking the worker trace back to the originating `POST /api/documents` API trace.

---

## 5. Acceptance Criteria & Verification

* **API Unit Test**: Verify `S3Service.generatePresignedPost` includes `x-amz-meta-traceparent` in both `fields` and `Conditions` when an active OTel span is present, and omits it when no active span exists.
* **Worker Unit Test**: Verify with `InMemorySpanExporter` that `S3StorageProvider.download_file` reads `Metadata["traceparent"]` from mocked `head_object` response and produces a `worker.process_job` span containing a valid `Link` pointing to the API `trace_id` and `span_id`.
* **No Schema/Frontend Changes**: Zero Prisma migrations and zero modifications to `apps/frontend`.
