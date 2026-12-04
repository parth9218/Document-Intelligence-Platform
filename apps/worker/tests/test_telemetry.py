import json
import logging
import os
import sys
import unittest
from unittest.mock import MagicMock, patch

# Ensure apps/worker is on sys.path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import app.telemetry.otel as otel_module
from app.utils.logger import JsonFormatter, setup_logging


class TestWorkerTelemetry(unittest.TestCase):
    def tearDown(self):
        otel_module.shutdown_telemetry()
        setup_logging()

    def test_init_telemetry_disabled_via_env(self):
        with patch.dict(os.environ, {"OTEL_SDK_DISABLED": "true"}, clear=False):
            result = otel_module.init_telemetry()
            self.assertFalse(result)
            self.assertFalse(otel_module._initialized)

    def test_init_and_shutdown_telemetry(self):
        with patch.dict(
            os.environ,
            {"OTEL_SDK_DISABLED": "false", "OTEL_SERVICE_NAME": "docintel-worker-test"},
            clear=False,
        ), patch("app.telemetry.otel.OTLPSpanExporter") as mock_span_exp, patch(
            "app.telemetry.otel.OTLPMetricExporter"
        ) as mock_metric_exp, patch(
            "app.telemetry.otel.OTLPLogExporter"
        ) as mock_log_exp, patch(
            "app.telemetry.otel.BotocoreInstrumentor"
        ) as mock_boto, patch(
            "app.telemetry.otel.SQLAlchemyInstrumentor"
        ) as mock_sqla, patch(
            "app.telemetry.otel.LoggingInstrumentor"
        ) as mock_log_inst:
            mock_span_exp.return_value = MagicMock()
            mock_metric_exp.return_value = MagicMock()
            mock_log_exp.return_value = MagicMock()

            initialized = otel_module.init_telemetry()
            self.assertTrue(initialized)
            self.assertTrue(otel_module._initialized)

            mock_boto.return_value.instrument.assert_called_once()
            mock_sqla.return_value.instrument.assert_called_once()
            mock_log_inst.return_value.instrument.assert_called_once_with(
                set_logging_format=False,
                log_hook=otel_module._inject_trace_context_to_record,
            )

            otel_module.shutdown_telemetry()
            self.assertFalse(otel_module._initialized)
            mock_boto.return_value.uninstrument.assert_called_once()
            mock_sqla.return_value.uninstrument.assert_called_once()
            mock_log_inst.return_value.uninstrument.assert_called_once()

    def test_setup_logging_preserves_otel_logging_handler(self):
        class LoggingHandler(logging.Handler):
            def emit(self, record):
                pass

        otel_handler = LoggingHandler()
        root = logging.getLogger()
        root.addHandler(otel_handler)
        try:
            setup_logging()
            self.assertIn(otel_handler, root.handlers)
        finally:
            root.removeHandler(otel_handler)

    def test_json_formatter_includes_non_zero_trace_fields(self):
        formatter = JsonFormatter()
        record = logging.LogRecord(
            name="worker",
            level=logging.INFO,
            pathname="",
            lineno=0,
            msg="Processing document",
            args=(),
            exc_info=None,
        )
        record.otelTraceID = "4bf92f3577b34da6a3ce929d0e0e4736"
        record.otelSpanID = "00f067aa0ba902b7"
        record.otelTraceFlags = "01"
        record.document_id = "doc-123"
        record.session_id = "sess-456"

        payload = json.loads(formatter.format(record))
        self.assertEqual(payload["trace_id"], "4bf92f3577b34da6a3ce929d0e0e4736")
        self.assertEqual(payload["span_id"], "00f067aa0ba902b7")
        self.assertEqual(payload["trace_flags"], "01")
        self.assertEqual(payload["document_id"], "doc-123")
        self.assertEqual(payload["session_id"], "sess-456")

    def test_json_formatter_omits_zero_or_missing_trace_fields(self):
        formatter = JsonFormatter()
        record = logging.LogRecord(
            name="worker",
            level=logging.INFO,
            pathname="",
            lineno=0,
            msg="No active span",
            args=(),
            exc_info=None,
        )
        record.otelTraceID = "0" * 32
        record.otelSpanID = "0"
        record.otelTraceFlags = "00"

        payload = json.loads(formatter.format(record))
        self.assertNotIn("trace_id", payload)
        self.assertNotIn("span_id", payload)
        self.assertNotIn("trace_flags", payload)

    def test_inject_trace_context_to_record(self):
        mock_span = MagicMock()
        mock_ctx = MagicMock()
        mock_ctx.is_valid = True
        mock_ctx.trace_id = 0x4BF92F3577B34DA6A3CE929D0E0E4736
        mock_ctx.span_id = 0x00F067AA0BA902B7
        mock_ctx.trace_flags = 1
        mock_span.get_span_context.return_value = mock_ctx

        record = logging.LogRecord("worker", logging.INFO, "", 0, "msg", (), None)
        otel_module._inject_trace_context_to_record(mock_span, record)

        self.assertEqual(record.otelTraceID, "4bf92f3577b34da6a3ce929d0e0e4736")
        self.assertEqual(record.otelSpanID, "00f067aa0ba902b7")
        self.assertEqual(record.otelTraceFlags, "01")

    def test_worker_process_job_links_s3_traceparent_metadata(self):
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import SimpleSpanProcessor
        from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

        with patch.dict(os.environ, {"OTEL_SDK_DISABLED": "false"}):
            from app.handlers import job_handler as job_handler_module
            from app.services.storage_service import S3StorageProvider

            exporter = InMemorySpanExporter()
            provider = TracerProvider()
            provider.add_span_processor(SimpleSpanProcessor(exporter))
            test_tracer = provider.get_tracer("test.worker")

            api_trace_id_hex = "4bf92f3577b34da6a3ce929d0e0e4736"
            api_span_id_hex = "00f067aa0ba902b7"
            traceparent = f"00-{api_trace_id_hex}-{api_span_id_hex}-01"

            mock_s3_client = MagicMock()
            mock_s3_client.head_object.return_value = {
                "ContentLength": 128,
                "ContentType": "application/pdf",
                "Metadata": {"traceparent": traceparent},
            }
            storage_provider = S3StorageProvider(s3_client=mock_s3_client)

            mock_doc = MagicMock()
            mock_doc.s3_key = "sessions/sess-1/documents/doc-1/file.pdf"
            mock_doc.file_size_bytes = 128
            mock_doc.mime_type = "application/pdf"

            mock_job = MagicMock()
            mock_job.status = "uploaded"
            mock_job.checkpoint_index = None

            mock_db = MagicMock()
            mock_db.__enter__ = MagicMock(return_value=mock_db)
            mock_db.__exit__ = MagicMock(return_value=False)

            with patch.object(job_handler_module, "tracer", test_tracer), patch(
                "app.handlers.job_handler.get_db", return_value=mock_db
            ), patch(
                "app.handlers.job_handler.JobRepository.get_job_by_document_id", return_value=mock_job
            ), patch(
                "app.handlers.job_handler.JobRepository.update_job_status"
            ), patch(
                "app.handlers.job_handler.JobRepository.mark_job_completed"
            ), patch(
                "app.services.document_service.JobRepository.get_document_by_id", return_value=mock_doc
            ), patch(
                "app.services.document_service.JobRepository.get_job_by_document_id", return_value=mock_job
            ), patch(
                "app.services.document_service.JobRepository.update_job_status"
            ), patch(
                "app.services.document_service.get_storage_provider", return_value=storage_provider
            ), patch(
                "app.services.document_service.ExtractorService"
            ) as mock_extractor_cls, patch(
                "app.services.document_service.ChunkerService"
            ) as mock_chunker_cls, patch(
                "app.services.document_service.get_embedding_provider"
            ), patch(
                "app.services.storage_service.tempfile.NamedTemporaryFile"
            ) as mock_temp:
                mock_file = MagicMock()
                mock_file.name = "/tmp/nonexistent-otel-test.pdf"
                mock_temp.return_value = mock_file
                mock_extractor_cls.return_value.extract_text.return_value = []
                mock_chunker_cls.return_value.chunk_document.return_value = []

                handler = job_handler_module.JobHandler(worker_id="worker-test-1")
                handler.process_job("doc-1", "sess-1")

            spans = exporter.get_finished_spans()
            process_spans = [s for s in spans if s.name == "worker.process_job"]
            self.assertEqual(len(process_spans), 1)
            span = process_spans[0]
            self.assertEqual(span.attributes["document_id"], "doc-1")
            self.assertEqual(span.attributes["session_id"], "sess-1")
            self.assertEqual(span.attributes["worker_id"], "worker-test-1")
            self.assertEqual(len(span.links), 1)
            linked_ctx = span.links[0].context
            self.assertEqual(format(linked_ctx.trace_id, "032x"), api_trace_id_hex)
            self.assertEqual(format(linked_ctx.span_id, "016x"), api_span_id_hex)


if __name__ == "__main__":
    unittest.main()
