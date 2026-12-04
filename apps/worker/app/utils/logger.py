from app.config.settings import settings
import logging
import json
import sys
from typing import Optional

class JsonFormatter(logging.Formatter):
    """Custom formatter to output logs in structured JSON format for production telemetry."""

    _ZERO_TRACE_IDS = frozenset({"", "0", "0" * 32})
    _ZERO_SPAN_IDS = frozenset({"", "0", "0" * 16})
    _ZERO_TRACE_FLAGS = frozenset({"", "0", "00"})

    def format(self, record: logging.LogRecord) -> str:
        log_data = {
            "timestamp": self.formatTime(record, self.datefmt),
            "level": record.levelname,
            "message": record.getMessage(),
            "logger": record.name,
        }
        # Inject OpenTelemetry trace correlation fields when present and non-zero
        trace_id = getattr(record, "otelTraceID", None)
        if isinstance(trace_id, str) and trace_id not in self._ZERO_TRACE_IDS:
            log_data["trace_id"] = trace_id

        span_id = getattr(record, "otelSpanID", None)
        if isinstance(span_id, str) and span_id not in self._ZERO_SPAN_IDS:
            log_data["span_id"] = span_id

        trace_flags = getattr(record, "otelTraceFlags", None)
        if isinstance(trace_flags, str) and trace_flags not in self._ZERO_TRACE_FLAGS:
            log_data["trace_flags"] = trace_flags

        # Inject standard contextual fields if present in record extra
        for field in ["job_id", "document_id", "session_id", "correlation_id"]:
            if hasattr(record, field):
                log_data[field] = getattr(record, field)

        # Inject any other extra dictionary properties
        if hasattr(record, "extra_fields"):
            log_data.update(record.extra_fields)

        return json.dumps(log_data)

# Global logger instance
logger = logging.getLogger("worker")

# Resolved once at import time so every callsite stays a one-liner.
_DEBUG_LOG: bool = settings.DEBUG_LOG


def log_exception(message: str, extra: Optional[dict] = None) -> None:
    """Log an error message and — when DEBUG_LOG=true — attach the full stack trace.

    Call this inside every ``except`` block instead of ``logger.error``.
    ``exc_info=True`` passes the current exception context to the logging
    framework, which renders it as a traceback only when the flag is set.

    Args:
        message: Human-readable error description.
        extra:   Optional structured fields forwarded to the log record
                 (e.g. ``{"document_id": "...", "session_id": "..."}``)
    """
    logger.error(message, exc_info=_DEBUG_LOG, extra=extra or {})


def setup_logging() -> None:
    """Configure system-wide logging: human-readable in local, structured JSON in cloud environments (dev, stg, prod)."""
    # Remove existing non-OTel handlers to prevent duplicate logs while preserving OTLP LoggingHandler if active
    root = logging.getLogger()
    if root.handlers:
        for handler in list(root.handlers):
            if type(handler).__name__ != "LoggingHandler":
                root.removeHandler(handler)
            
    handler = logging.StreamHandler(sys.stdout)
    
    if settings.PYTHON_ENV == "local":
        formatter = logging.Formatter(
            fmt="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
            datefmt="%Y-%m-%d %H:%M:%S"
        )
    else:
        formatter = JsonFormatter()
        
    handler.setFormatter(formatter)
    root.addHandler(handler)
    root.setLevel(logging.INFO)
