import json
import os
import sys
import unittest
from unittest.mock import MagicMock, patch

from botocore.exceptions import ClientError
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import InMemoryMetricReader
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

# Ensure apps/worker is on sys.path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import main
import app.consumers.sqs_consumer as sqs_consumer_mod
import app.handlers.job_handler as job_handler_mod
import app.services.document_service as document_service_mod
import app.services.embeddings as embeddings_mod
from app.errors import PermanentFailure, TransientFailure
from app.models import Document, ProcessingJob
from app.services.embeddings import BedrockEmbeddingProvider


def _extract_metric_points(metric_data, metric_name: str):
    """Return all data points for a given metric name from InMemoryMetricReader output."""
    if metric_data is None:
        return []
    points = []
    for resource_metric in metric_data.resource_metrics:
        for scope_metric in resource_metric.scope_metrics:
            for metric in scope_metric.metrics:
                if metric.name == metric_name:
                    points.extend(metric.data.data_points)
    return points


class TestWorkerPipelineTelemetry(unittest.TestCase):
    def setUp(self):
        self.span_exporter = InMemorySpanExporter()
        self.tracer_provider = TracerProvider()
        self.tracer_provider.add_span_processor(SimpleSpanProcessor(self.span_exporter))
        self.test_tracer = self.tracer_provider.get_tracer("docintel-worker-test")

        self.metric_reader = InMemoryMetricReader()
        self.meter_provider = MeterProvider(metric_readers=[self.metric_reader])
        self.test_meter = self.meter_provider.get_meter("docintel-worker-test")

        # Create isolated instruments bound to this test's MeterProvider
        self.job_duration_ms = self.test_meter.create_histogram(
            name="rag.worker.job.duration_ms", unit="ms"
        )
        self.stage_duration_ms = self.test_meter.create_histogram(
            name="rag.worker.stage.duration_ms", unit="ms"
        )
        self.document_pages_total = self.test_meter.create_histogram(
            name="rag.worker.document.pages_total", unit="{page}"
        )
        self.document_chunks_total = self.test_meter.create_histogram(
            name="rag.worker.document.chunks_total", unit="{chunk}"
        )
        self.checkpoint_resumes_total = self.test_meter.create_counter(
            name="rag.worker.checkpoint_resumes_total", unit="{resume}"
        )
        self.bedrock_throttle_retries_total = self.test_meter.create_counter(
            name="rag.worker.bedrock.throttle_retries_total", unit="{retry}"
        )
        self.sqs_messages_processed_total = self.test_meter.create_counter(
            name="rag.worker.sqs.messages_processed_total", unit="{message}"
        )

        self._patchers = [
            patch.object(job_handler_mod, "tracer", self.test_tracer),
            patch.object(job_handler_mod, "job_duration_ms", self.job_duration_ms),
            patch.object(document_service_mod, "tracer", self.test_tracer),
            patch.object(document_service_mod, "stage_duration_ms", self.stage_duration_ms),
            patch.object(document_service_mod, "document_pages_total", self.document_pages_total),
            patch.object(document_service_mod, "document_chunks_total", self.document_chunks_total),
            patch.object(document_service_mod, "checkpoint_resumes_total", self.checkpoint_resumes_total),
            patch.object(
                embeddings_mod,
                "bedrock_throttle_retries_total",
                self.bedrock_throttle_retries_total,
            ),
            patch.object(
                sqs_consumer_mod,
                "sqs_messages_processed_total",
                self.sqs_messages_processed_total,
            ),
            patch.object(
                main,
                "sqs_messages_processed_total",
                self.sqs_messages_processed_total,
            ),
        ]
        for p in self._patchers:
            p.start()

        self.doc_id = "00000000-0000-0000-0000-000000000001"
        self.sess_id = "00000000-0000-0000-0000-000000000002"
        self.s3_key = f"sessions/{self.sess_id}/documents/{self.doc_id}/original"

    def tearDown(self):
        for p in reversed(self._patchers):
            p.stop()
        self.tracer_provider.shutdown()
        self.meter_provider.shutdown()

    def _build_mock_db(self, checkpoint_index=None):
        mock_db = MagicMock()
        mock_job = ProcessingJob(
            id=self.doc_id,
            document_id=self.doc_id,
            session_id=self.sess_id,
            status="pending_upload",
            checkpoint_index=checkpoint_index,
        )
        mock_doc = Document(
            id=self.doc_id,
            session_id=self.sess_id,
            filename="secret_report.pdf",
            mime_type="application/pdf",
            file_size_bytes=1024,
            s3_key=self.s3_key,
            status="pending_upload",
        )

        def mock_query(model):
            q = MagicMock()
            if model == ProcessingJob:
                q.filter.return_value.first.return_value = mock_job
            elif model == Document:
                q.filter.return_value.first.return_value = mock_doc
            return q

        mock_db.query.side_effect = mock_query
        return mock_db, mock_job, mock_doc

    @patch("app.handlers.job_handler.get_db")
    @patch("app.services.document_service.get_embedding_provider")
    @patch("app.services.document_service.ExtractorService")
    @patch("app.services.document_service.get_storage_provider")
    def test_process_job_emits_spans_stage_metrics_and_guards_pii(
        self,
        mock_get_storage,
        mock_extractor_cls,
        mock_get_embedding_provider,
        mock_get_db,
    ):
        sensitive_text = "SENSITIVE_PII_TEXT_DO_NOT_LEAK"
        mock_storage = MagicMock()
        mock_storage.download_file.return_value = "/tmp/nonexistent-mock.pdf"
        mock_get_storage.return_value = mock_storage

        mock_extractor = MagicMock()
        mock_extractor.extract_text.return_value = [
            (1, sensitive_text),
            (2, "Second page content"),
        ]
        mock_extractor_cls.return_value = mock_extractor

        mock_embedder = MagicMock()
        mock_embedder.embed_chunk.return_value = [0.42] * 1024
        mock_get_embedding_provider.return_value = mock_embedder

        mock_db, _, _ = self._build_mock_db(checkpoint_index=None)
        mock_get_db.return_value.__enter__.return_value = mock_db

        handler = job_handler_mod.JobHandler(worker_id="worker-test-1")
        outcome = handler.process_job(self.doc_id, self.sess_id)
        self.assertEqual(outcome, "completed")

        spans = self.span_exporter.get_finished_spans()
        span_names = [s.name for s in spans]

        expected_stages = [
            "downloading",
            "validating",
            "extracting",
            "chunking",
            "embedding",
            "db_upsert",
        ]
        for stage in expected_stages:
            self.assertIn(f"worker.stage.{stage}", span_names)
        self.assertIn("worker.process_job", span_names)

        root_span = next(s for s in spans if s.name == "worker.process_job")
        self.assertEqual(root_span.attributes.get("document_id"), self.doc_id)
        self.assertEqual(root_span.attributes.get("session_id"), self.sess_id)
        self.assertEqual(root_span.attributes.get("worker_id"), "worker-test-1")
        self.assertEqual(root_span.attributes.get("job.status"), "completed")

        # Verify stage spans are children of worker.process_job and contain no PII
        for s in spans:
            attr_blob = json.dumps(dict(s.attributes or {}), default=str)
            self.assertNotIn(sensitive_text, attr_blob)
            self.assertNotIn("0.42", attr_blob)
            if s.name.startswith("worker.stage."):
                self.assertEqual(s.parent.span_id, root_span.context.span_id)

        metric_data = self.metric_reader.get_metrics_data()

        job_points = _extract_metric_points(metric_data, "rag.worker.job.duration_ms")
        self.assertEqual(len(job_points), 1)
        self.assertEqual(job_points[0].attributes.get("status"), "completed")
        self.assertGreaterEqual(job_points[0].sum, 0.0)

        stage_points = _extract_metric_points(metric_data, "rag.worker.stage.duration_ms")
        recorded_stages = {p.attributes.get("stage") for p in stage_points}
        self.assertEqual(recorded_stages, set(expected_stages))

        page_points = _extract_metric_points(metric_data, "rag.worker.document.pages_total")
        self.assertEqual(len(page_points), 1)
        self.assertEqual(page_points[0].sum, 2)

        chunk_points = _extract_metric_points(metric_data, "rag.worker.document.chunks_total")
        self.assertEqual(len(chunk_points), 1)
        self.assertGreaterEqual(chunk_points[0].sum, 1)

        resume_points = _extract_metric_points(metric_data, "rag.worker.checkpoint_resumes_total")
        self.assertEqual(len(resume_points), 0)

    @patch("app.handlers.job_handler.get_db")
    @patch("app.services.document_service.get_embedding_provider")
    @patch("app.services.document_service.ExtractorService")
    @patch("app.services.document_service.get_storage_provider")
    def test_checkpoint_resume_increments_counter(
        self,
        mock_get_storage,
        mock_extractor_cls,
        mock_get_embedding_provider,
        mock_get_db,
    ):
        mock_storage = MagicMock()
        mock_storage.download_file.return_value = "/tmp/nonexistent-mock.pdf"
        mock_get_storage.return_value = mock_storage

        mock_extractor = MagicMock()
        mock_extractor.extract_text.return_value = [(1, "Short text")]
        mock_extractor_cls.return_value = mock_extractor

        mock_get_embedding_provider.return_value = MagicMock()
        # checkpoint_index=0 means resume_batch_index=1 (> 0)
        mock_db, _, _ = self._build_mock_db(checkpoint_index=0)
        mock_get_db.return_value.__enter__.return_value = mock_db

        handler = job_handler_mod.JobHandler(worker_id="worker-test-2")
        handler.process_job(self.doc_id, self.sess_id)

        metric_data = self.metric_reader.get_metrics_data()
        resume_points = _extract_metric_points(metric_data, "rag.worker.checkpoint_resumes_total")
        self.assertEqual(len(resume_points), 1)
        self.assertEqual(resume_points[0].value, 1)

    @patch("app.handlers.job_handler.get_db")
    @patch("app.services.document_service.get_storage_provider")
    def test_job_duration_records_permanent_and_transient_failures(
        self, mock_get_storage, mock_get_db
    ):
        # 1. PermanentFailure inside DocumentService (swallowed by JobHandler)
        mock_storage = MagicMock()
        mock_storage.download_file.side_effect = PermanentFailure("file_not_found", "Missing")
        mock_get_storage.return_value = mock_storage

        mock_db, _, _ = self._build_mock_db()
        mock_get_db.return_value.__enter__.return_value = mock_db

        handler = job_handler_mod.JobHandler(worker_id="worker-test-3")
        outcome = handler.process_job(self.doc_id, self.sess_id)
        self.assertEqual(outcome, "permanent_failure")

        # 2. TransientFailure (unhandled exception converted to TransientFailure)
        mock_storage.download_file.side_effect = RuntimeError("Network timeout")
        with self.assertRaises(TransientFailure):
            handler.process_job(self.doc_id, self.sess_id)

        metric_data = self.metric_reader.get_metrics_data()
        job_points = _extract_metric_points(metric_data, "rag.worker.job.duration_ms")
        statuses = {p.attributes.get("status") for p in job_points}
        self.assertEqual(statuses, {"permanent_failure", "transient_failure"})

    @patch("app.services.embeddings.time.sleep")
    def test_bedrock_throttle_retries_counter(self, mock_sleep):
        mock_bedrock_client = MagicMock()
        throttle_err = ClientError(
            {"Error": {"Code": "ThrottlingException", "Message": "Rate exceeded"}},
            "InvokeModel",
        )
        service_err = ClientError(
            {"Error": {"Code": "ServiceUnavailableException", "Message": "Busy"}},
            "InvokeModel",
        )
        ok_body = MagicMock()
        ok_body.read.return_value = json.dumps({"embedding": [0.1] * 1024}).encode("utf-8")
        mock_bedrock_client.invoke_model.side_effect = [
            throttle_err,
            service_err,
            {"body": ok_body},
        ]

        provider = BedrockEmbeddingProvider(bedrock_client=mock_bedrock_client)
        vec = provider.embed_chunk("hello world")
        self.assertEqual(len(vec), 1024)
        self.assertEqual(mock_sleep.call_count, 2)

        metric_data = self.metric_reader.get_metrics_data()
        retry_points = _extract_metric_points(
            metric_data, "rag.worker.bedrock.throttle_retries_total"
        )
        total_retries = sum(p.value for p in retry_points)
        self.assertEqual(total_retries, 2)

    def test_sqs_consumer_and_dlq_outcomes_recorded(self):
        mock_sqs = MagicMock()
        mock_handler = MagicMock()
        consumer = sqs_consumer_mod.SqsConsumer(sqs_client=mock_sqs, job_handler=mock_handler)
        queue_url = "http://mock-queue"

        def make_msg():
            return {
                "MessageId": "m-1",
                "ReceiptHandle": "rh-1",
                "Body": json.dumps(
                    {
                        "Records": [
                            {
                                "s3": {
                                    "bucket": {"name": "b"},
                                    "object": {"key": self.s3_key},
                                }
                            }
                        ]
                    }
                ),
            }

        # 1. success
        mock_handler.process_job.return_value = "completed"
        consumer.process_single_message(make_msg(), queue_url)

        # 2. permanent_failure (handler-managed return)
        mock_handler.process_job.return_value = "permanent_failure"
        consumer.process_single_message(make_msg(), queue_url)

        # 3. transient_failure
        mock_handler.process_job.side_effect = TransientFailure("retry")
        consumer.process_single_message(make_msg(), queue_url)

        # 4. dlq poller (run 1 iteration)
        mock_sqs.receive_messages.return_value = [make_msg()]
        with patch.object(main, "shutdown_requested", False), patch(
            "main.time.sleep", side_effect=lambda _: setattr(main, "shutdown_requested", True)
        ):
            main.run_dlq_poller(mock_sqs, mock_handler, "http://mock-dlq")
            main.shutdown_requested = False

        metric_data = self.metric_reader.get_metrics_data()
        sqs_points = _extract_metric_points(
            metric_data, "rag.worker.sqs.messages_processed_total"
        )
        outcomes = {p.attributes.get("outcome"): p.value for p in sqs_points}
        self.assertEqual(
            outcomes,
            {
                "success": 1,
                "permanent_failure": 1,
                "transient_failure": 1,
                "dlq": 1,
            },
        )


if __name__ == "__main__":
    unittest.main()
