"""Centralized OpenTelemetry meter, tracer, and custom pipeline instruments for the worker."""

from opentelemetry import metrics, trace

METER_NAME = "docintel-worker"
TRACER_NAME = "docintel-worker"

meter = metrics.get_meter(METER_NAME)
tracer = trace.get_tracer(TRACER_NAME)

# ---------------------------------------------------------------------------
# Ingestion Job & Stage Telemetry
# ---------------------------------------------------------------------------

job_duration_ms = meter.create_histogram(
    name="rag.worker.job.duration_ms",
    description="End-to-end ingestion job execution duration in milliseconds",
    unit="ms",
)

stage_duration_ms = meter.create_histogram(
    name="rag.worker.stage.duration_ms",
    description="Duration of individual ingestion pipeline stages in milliseconds",
    unit="ms",
)

# ---------------------------------------------------------------------------
# Throughput & Checkpointing
# ---------------------------------------------------------------------------

document_pages_total = meter.create_histogram(
    name="rag.worker.document.pages_total",
    description="Number of pages extracted per document",
    unit="{page}",
)

document_chunks_total = meter.create_histogram(
    name="rag.worker.document.chunks_total",
    description="Number of chunks produced per document",
    unit="{chunk}",
)

checkpoint_resumes_total = meter.create_counter(
    name="rag.worker.checkpoint_resumes_total",
    description="Total number of jobs resumed from a non-zero batch checkpoint",
    unit="{resume}",
)

# ---------------------------------------------------------------------------
# Bedrock & SQS Health
# ---------------------------------------------------------------------------

bedrock_throttle_retries_total = meter.create_counter(
    name="rag.worker.bedrock.throttle_retries_total",
    description="Total Bedrock embedding retries due to throttling or service unavailability",
    unit="{retry}",
)

sqs_messages_processed_total = meter.create_counter(
    name="rag.worker.sqs.messages_processed_total",
    description="Total SQS messages processed by outcome",
    unit="{message}",
)
