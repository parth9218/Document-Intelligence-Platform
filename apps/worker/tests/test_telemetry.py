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
        with patch.object(otel_module.settings, "OTEL_SDK_DISABLED", True):
            result = otel_module.init_telemetry()
            self.assertFalse(result)
            self.assertFalse(otel_module._initialized)

    def test_init_and_shutdown_telemetry(self):
        with patch.object(otel_module.settings, "OTEL_SDK_DISABLED", False), patch.object(
            otel_module.settings, "OTEL_SERVICE_NAME", "docintel-worker-test"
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


if __name__ == "__main__":
    unittest.main()
