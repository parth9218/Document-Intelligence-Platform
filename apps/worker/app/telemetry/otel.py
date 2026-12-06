import logging
import sys
from typing import Any, Optional

from opentelemetry import metrics, trace
from opentelemetry._logs import set_logger_provider
from opentelemetry.exporter.otlp.proto.grpc._log_exporter import OTLPLogExporter
from opentelemetry.exporter.otlp.proto.grpc.metric_exporter import OTLPMetricExporter
from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.botocore import BotocoreInstrumentor
from opentelemetry.instrumentation.logging import LoggingInstrumentor
from opentelemetry.instrumentation.sqlalchemy import SQLAlchemyInstrumentor
from opentelemetry.sdk._logs import LoggerProvider
from opentelemetry.sdk._logs.export import BatchLogRecordProcessor
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

from app.config.settings import settings

_tracer_provider: Optional[TracerProvider] = None
_meter_provider: Optional[MeterProvider] = None
_logger_provider: Optional[LoggerProvider] = None
_initialized: bool = False


def _inject_trace_context_to_record(span: Any, record: logging.LogRecord) -> None:
    """Inject active W3C trace_id, span_id, and trace_flags onto Python LogRecord."""
    ctx = span.get_span_context()
    if ctx and ctx.is_valid:
        record.otelTraceID = format(ctx.trace_id, "032x")
        record.otelSpanID = format(ctx.span_id, "016x")
        record.otelTraceFlags = format(int(ctx.trace_flags), "02x")


def init_telemetry() -> bool:
    """Bootstrap OpenTelemetry SDK (Traces, Metrics, Logs) and auto-instrumentation.

    Respects ``OTEL_SDK_DISABLED=true`` (no-op during offline unit tests).
    Returns ``True`` if OTLP telemetry was initialized, ``False`` if disabled.
    """
    global _tracer_provider, _meter_provider, _logger_provider, _initialized

    if _initialized:
        return True

    if settings.OTEL_SDK_DISABLED:
        return False

    resource = Resource.create(
        {
            "service.name": settings.OTEL_SERVICE_NAME,
            "deployment.environment": settings.PYTHON_ENV,
        }
    )

    exporter_kwargs = (
        {"endpoint": settings.OTEL_EXPORTER_OTLP_ENDPOINT}
        if settings.OTEL_EXPORTER_OTLP_ENDPOINT
        else {}
    )

    # Traces
    _tracer_provider = TracerProvider(resource=resource)
    _tracer_provider.add_span_processor(
        BatchSpanProcessor(OTLPSpanExporter(**exporter_kwargs))
    )
    trace.set_tracer_provider(_tracer_provider)

    # Metrics
    metric_reader = PeriodicExportingMetricReader(OTLPMetricExporter(**exporter_kwargs))
    _meter_provider = MeterProvider(resource=resource, metric_readers=[metric_reader])
    metrics.set_meter_provider(_meter_provider)

    # Logs (OTLP)
    _logger_provider = LoggerProvider(resource=resource)
    _logger_provider.add_log_record_processor(
        BatchLogRecordProcessor(OTLPLogExporter(**exporter_kwargs))
    )
    set_logger_provider(_logger_provider)

    # Auto-instrumentation (LoggingInstrumentor attaches the OTel LoggingHandler to root logger)
    BotocoreInstrumentor().instrument()

    db_module = sys.modules.get("app.models.db")
    db_engine = getattr(db_module, "engine", None) if db_module is not None else None
    if db_engine is not None:
        SQLAlchemyInstrumentor().instrument(engine=db_engine)
    else:
        SQLAlchemyInstrumentor().instrument()

    LoggingInstrumentor().instrument(
        set_logging_format=False,
        log_hook=_inject_trace_context_to_record,
    )

    _initialized = True
    return True


def shutdown_telemetry() -> None:
    """Flush and shut down OpenTelemetry providers and detach auto-instrumentation."""
    global _tracer_provider, _meter_provider, _logger_provider, _initialized

    if not _initialized:
        return

    for instrumentor_cls in (BotocoreInstrumentor, SQLAlchemyInstrumentor, LoggingInstrumentor):
        try:
            instrumentor_cls().uninstrument()
        except Exception:
            pass

    for provider in (_tracer_provider, _meter_provider, _logger_provider):
        if provider is not None:
            try:
                provider.shutdown()
            except Exception:
                pass

    _tracer_provider = None
    _meter_provider = None
    _logger_provider = None
    _initialized = False
