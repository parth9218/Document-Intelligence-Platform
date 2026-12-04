# Task 606: Worker Custom Pipeline Spans & Metrics

## 1. Goal

Instrument `apps/worker` with manual OpenTelemetry spans and metrics (`opentelemetry-api`) covering ingestion job outcomes, per-stage latencies, document throughput/checkpoint resumes, Bedrock throttling retries, and SQS message processing outcomes.

> **Reference**: See [observability-plan.md](file:///Users/parth/RAG/Document%20Intelligence%20Platform/docs/observability/observability-plan.md) Sections 1.2, 3.1, and Phased Execution Plan (Phase C).

---

## 2. Prerequisites & Dependencies

* Task 603 (Worker OTel SDK bootstrap)
* Task 604 (S3 traceparent Span Link integration)

---

## 3. Scope of Modifications

* `apps/worker/app/telemetry/metrics.py` (new — centralized meter & instrument definitions)
* `apps/worker/app/handlers/job_handler.py`
* `apps/worker/app/services/document_service.py`
* `apps/worker/app/services/embeddings.py`
* `apps/worker/app/consumers/sqs_consumer.py`
* Unit tests in `apps/worker/tests/`

---

## 4. Implementation Details

Create `apps/worker/app/telemetry/metrics.py` exposing a shared `Meter` (`docintel-worker`) and the following instruments:

### 4.1 Ingestion Job & Stage Telemetry
* `rag.worker.job.duration_ms` (`Histogram`, attribute `status: 'completed' | 'permanent_failure' | 'transient_failure'`) wrapping `JobHandler` / `DocumentService` job execution.
* `rag.worker.stage.duration_ms` (`Histogram`, attribute `stage: 'downloading' | 'validating' | 'extracting' | 'chunking' | 'embedding' | 'db_upsert'`) with child spans (`worker.stage.<stage>`) around each pipeline stage.

### 4.2 Throughput & Checkpointing
* `rag.worker.document.pages_total` (`Histogram`) recorded after PyMuPDF extraction.
* `rag.worker.document.chunks_total` (`Histogram`) recorded after paragraph chunking.
* `rag.worker.checkpoint_resumes_total` (`Counter`) incremented whenever `resume_batch_index > 0` on job start.

### 4.3 Bedrock & SQS Health
* `rag.worker.bedrock.throttle_retries_total` (`Counter`) incremented in `BedrockEmbeddingProvider` when retrying `ThrottlingException` or `ServiceUnavailableException`.
* `rag.worker.sqs.messages_processed_total` (`Counter`, attribute `outcome: 'success' | 'permanent_failure' | 'transient_failure' | 'dlq'`) recorded in `sqs_consumer.py` and the DLQ bridge poller.

### 4.4 PII Guard
Do **not** attach extracted PDF page text, raw chunk text, or embedding float arrays as span or metric attributes.

---

## 5. Acceptance Criteria & Verification

* `cd apps/worker && python -m unittest` passes all existing and new tests.
* New unit tests using `InMemorySpanExporter` and `InMemoryMetricReader` verify:
  * `worker.process_job` and stage child spans are emitted with expected attributes.
  * `rag.worker.stage.duration_ms`, `rag.worker.bedrock.throttle_retries_total`, and `rag.worker.checkpoint_resumes_total` record expected values.
