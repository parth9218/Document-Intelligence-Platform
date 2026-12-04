// OpenTelemetry SDK bootstrap — MUST be imported before Express, Prisma, pg, or AWS SDK.
if ((process.env.NODE_ENV || 'local') === 'local') {
  try {
    // Load local .env before reading OTEL_* flags; dotenv is a devDependency pruned in prod images.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('dotenv').config();
  } catch {
    // Ignore when dotenv is not installed (e.g., production container image).
  }
}

import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-grpc';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-grpc';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-grpc';
import { Instrumentation } from '@opentelemetry/instrumentation';
import { WinstonInstrumentation } from '@opentelemetry/instrumentation-winston';
import { defaultResource, resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { PrismaInstrumentation } from '@prisma/instrumentation';
import { IncomingMessage } from 'http';

let sdk: NodeSDK | null = null;
let shutdownPromise: Promise<void> | null = null;

function initTelemetry(): NodeSDK | null {
  if (process.env.OTEL_SDK_DISABLED === 'true') {
    return null;
  }

  const nodeEnv = process.env.NODE_ENV || 'local';
  const serviceName = process.env.OTEL_SERVICE_NAME || 'docintel-api';
  const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const exporterConfig = otlpEndpoint ? { url: otlpEndpoint } : undefined;

  const resource = defaultResource().merge(
    resourceFromAttributes({
      [ATTR_SERVICE_NAME]: serviceName,
      'deployment.environment': nodeEnv,
    }),
  );

  const traceExporter = new OTLPTraceExporter(exporterConfig);
  const metricReader = new PeriodicExportingMetricReader({
    exporter: new OTLPMetricExporter(exporterConfig),
  });
  const logRecordProcessor = new BatchLogRecordProcessor({
    exporter: new OTLPLogExporter(exporterConfig),
  });

  const instrumentations: Array<Instrumentation | Instrumentation[]> = [
    getNodeAutoInstrumentations({
      '@opentelemetry/instrumentation-http': {
        ignoreIncomingRequestHook: (request: IncomingMessage): boolean => {
          const url = request.url || '';
          return url === '/health' || url.startsWith('/health?');
        },
      },
      // Registered explicitly below so it is not double-registered.
      '@opentelemetry/instrumentation-winston': {
        enabled: false,
      },
    }),
    new PrismaInstrumentation(),
    new WinstonInstrumentation({
      disableLogCorrelation: false,
      disableLogSending: false,
    }),
  ];

  const nodeSdk = new NodeSDK({
    resource,
    traceExporter,
    metricReaders: [metricReader],
    logRecordProcessors: [logRecordProcessor],
    instrumentations,
  });

  nodeSdk.start();
  return nodeSdk;
}

sdk = initTelemetry();

/**
 * Flushes buffered OpenTelemetry spans, metrics, and logs and shuts down the SDK.
 * Safe to call multiple times; resolves immediately when OTEL_SDK_DISABLED=true.
 */
export function shutdownTelemetry(): Promise<void> {
  if (!sdk) {
    return Promise.resolve();
  }
  if (!shutdownPromise) {
    shutdownPromise = sdk.shutdown().catch((err: unknown) => {
      // Write directly to stderr because the OTel log pipeline is shutting down.
      process.stderr.write(
        `[OTel] Error during SDK shutdown: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    });
  }
  return shutdownPromise;
}
