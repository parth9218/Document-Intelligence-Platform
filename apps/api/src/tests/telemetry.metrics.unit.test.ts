import crypto from 'crypto';
import request from 'supertest';
import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  DataPointType,
  InMemoryMetricExporter,
  MeterProvider,
  MetricData,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';

const metricExporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
const metricReader = new PeriodicExportingMetricReader({
  exporter: metricExporter,
  exportIntervalMillis: 60000,
});
const meterProvider = new MeterProvider({ readers: [metricReader] });
metrics.setGlobalMeterProvider(meterProvider);

const mockPrisma: any = {
  session: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
  document: {
    aggregate: jest.fn(),
    create: jest.fn(),
    updateMany: jest.fn(),
  },
  processingJob: {
    count: jest.fn(),
    findMany: jest.fn(),
    create: jest.fn(),
    updateMany: jest.fn(),
  },
  $transaction: jest.fn(),
  $queryRaw: jest.fn(),
};

jest.mock('../db', () => ({
  prisma: mockPrisma,
  pgPool: { connect: jest.fn() },
}));

const mockGeneratePresignedPost = jest.fn();
jest.mock('../services/s3.service', () => ({
  s3Service: {
    generatePresignedPost: mockGeneratePresignedPost,
  },
}));

const mockEmbedPipeline = jest.fn();
jest.mock('@xenova/transformers', () => ({
  pipeline: jest.fn(() => Promise.resolve(mockEmbedPipeline)),
}));

process.env.EMBEDDING_PROVIDER = 'local';
process.env.LLM_PROVIDER = 'local';

import type { SearchResultChunk } from '../services/search.service';

// Require after setGlobalMeterProvider so telemetry/metrics binds to the test MeterProvider
// eslint-disable-next-line @typescript-eslint/no-var-requires
const app = require('../app').default;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { sign } = require('../middlewares/session');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CitationValidator, LocalLlmProvider } = require('../services/llm.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { cleanupService } = require('../services/cleanup.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { documentService } = require('../services/document.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { searchService } = require('../services/search.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const telemetryMetrics = require('../telemetry/metrics');

const SESSION_SECRET =
  process.env.SESSION_SECRET || 'dev-session-secret-key-change-in-production-12345';
const COOKIE_NAME = 'session_token';

async function collectMetricsMap(): Promise<Map<string, MetricData>> {
  const { resourceMetrics } = await metricReader.collect();
  const map = new Map<string, MetricData>();
  for (const scopeMetric of resourceMetrics.scopeMetrics) {
    for (const metric of scopeMetric.metrics) {
      map.set(metric.descriptor.name, metric);
    }
  }
  return map;
}

function getSumValue(
  metric: MetricData | undefined,
  attrs?: Record<string, string>,
): number {
  if (!metric || metric.dataPointType !== DataPointType.SUM) return 0;
  return metric.dataPoints
    .filter((dp) => {
      if (!attrs) return true;
      return Object.entries(attrs).every(([k, v]) => dp.attributes[k] === v);
    })
    .reduce((sum, dp) => sum + dp.value, 0);
}

function getHistogramCount(
  metric: MetricData | undefined,
  attrs?: Record<string, string>,
): number {
  if (!metric || metric.dataPointType !== DataPointType.HISTOGRAM) return 0;
  return metric.dataPoints
    .filter((dp) => {
      if (!attrs) return true;
      return Object.entries(attrs).every(([k, v]) => dp.attributes[k] === v);
    })
    .reduce((sum, dp) => sum + dp.value.count, 0);
}

describe('API Custom RAG Metrics & Spans Unit Tests', () => {
  const sessionId = crypto.randomUUID();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const sessionToken = sign(rawToken, SESSION_SECRET);
  const authCookie = `${COOKIE_NAME}=${encodeURIComponent(sessionToken)}`;

  beforeEach(() => {
    const activeSession = {
      id: sessionId,
      session_token: sessionToken,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
      created_at: new Date(),
      last_active_at: new Date(),
    };
    mockPrisma.session.findUnique.mockResolvedValue(activeSession);
    mockPrisma.session.update.mockResolvedValue(activeSession);
    mockPrisma.$transaction.mockImplementation(async (arg: any) => {
      if (typeof arg === 'function') {
        return arg({
          document: { create: mockPrisma.document.create },
          processingJob: { create: mockPrisma.processingJob.create },
        });
      }
      return Promise.all(arg);
    });
    mockGeneratePresignedPost.mockResolvedValue({
      url: 'https://s3.example.com/bucket',
      fields: { key: 'test-key' },
    });
    mockEmbedPipeline.mockResolvedValue({
      data: new Float32Array(1024).fill(0.05),
    });
  });

  afterAll(async () => {
    await meterProvider.shutdown();
    metrics.disable();
  });

  describe('CitationValidator Grounding Metrics', () => {
    const mockChunks: SearchResultChunk[] = [
      {
        id: 'c1',
        documentId: 'd1',
        content: 'Chunk one',
        pageNumber: 1,
        distance: 0.1,
        filename: 'doc1.pdf',
      },
      {
        id: 'c2',
        documentId: 'd2',
        content: 'Chunk two',
        pageNumber: 2,
        distance: 0.2,
        filename: 'doc2.pdf',
      },
    ];

    it('increments rag.citations.verified_total for valid citations and rag.citations.stripped_hallucinated_total for out-of-range citations', async () => {
      const before = await collectMetricsMap();
      const verifiedBefore = getSumValue(before.get('rag.citations.verified_total'));
      const strippedBefore = getSumValue(
        before.get('rag.citations.stripped_hallucinated_total'),
      );

      const validator = new CitationValidator(mockChunks);
      const res1 = validator.extractAndValidate('Claim A [1] and [2], but fake [99].');
      const res2 = validator.extractAndValidate('Zero [0] and split [1');
      const res3 = validator.extractAndValidate('] plus hallucinated [5].');
      validator.flush();

      expect(res1.cleanToken).toBe('Claim A [1] and [2], but fake .');
      expect(res2.cleanToken).toBe('Zero  and split ');
      expect(res3.cleanToken).toBe('[1] plus hallucinated .');

      const after = await collectMetricsMap();
      expect(getSumValue(after.get('rag.citations.verified_total')) - verifiedBefore).toBe(3);
      expect(
        getSumValue(after.get('rag.citations.stripped_hallucinated_total')) - strippedBefore,
      ).toBe(3);
    });
  });

  describe('Upload Batch & Cleanup Metrics', () => {
    it('records accepted, concurrency_exceeded, and quota_exceeded outcomes', async () => {
      const before = await collectMetricsMap();
      const batchMetricBefore = before.get('rag.upload.batch_requests_total');
      const acceptedBefore = getSumValue(batchMetricBefore, { outcome: 'accepted' });
      const concurrencyBefore = getSumValue(batchMetricBefore, {
        outcome: 'concurrency_exceeded',
      });
      const quotaBefore = getSumValue(batchMetricBefore, { outcome: 'quota_exceeded' });

      // 1. Accepted
      mockPrisma.processingJob.count.mockResolvedValueOnce(0);
      mockPrisma.document.aggregate.mockResolvedValueOnce({
        _sum: { file_size_bytes: BigInt(0) },
      });
      await documentService.initializeUploadBatch(sessionId, [
        { filename: 'a.pdf', mimeType: 'application/pdf', fileSizeBytes: 1024 },
      ]);

      // 2. Concurrency exceeded
      mockPrisma.processingJob.count.mockResolvedValueOnce(5);
      await expect(
        documentService.initializeUploadBatch(sessionId, [
          { filename: 'b.pdf', mimeType: 'application/pdf', fileSizeBytes: 1024 },
        ]),
      ).rejects.toThrow();

      // 3. Quota exceeded
      mockPrisma.processingJob.count.mockResolvedValueOnce(0);
      mockPrisma.document.aggregate.mockResolvedValueOnce({
        _sum: { file_size_bytes: BigInt(52428800) },
      });
      await expect(
        documentService.initializeUploadBatch(sessionId, [
          { filename: 'c.pdf', mimeType: 'application/pdf', fileSizeBytes: 1024 },
        ]),
      ).rejects.toThrow();

      const after = await collectMetricsMap();
      const batchMetricAfter = after.get('rag.upload.batch_requests_total');
      expect(getSumValue(batchMetricAfter, { outcome: 'accepted' }) - acceptedBefore).toBe(1);
      expect(
        getSumValue(batchMetricAfter, { outcome: 'concurrency_exceeded' }) - concurrencyBefore,
      ).toBe(1);
      expect(
        getSumValue(batchMetricAfter, { outcome: 'quota_exceeded' }) - quotaBefore,
      ).toBe(1);
    });

    it('records orphan cleanup counts for expired and sqs_delivery_failure', async () => {
      const before = await collectMetricsMap();
      const orphanBefore = before.get('rag.upload.orphans_cleaned_total');
      const expiredBefore = getSumValue(orphanBefore, { reason: 'expired' });
      const sqsBefore = getSumValue(orphanBefore, { reason: 'sqs_delivery_failure' });

      mockPrisma.processingJob.findMany
        .mockResolvedValueOnce([{ document_id: 'd1' }, { document_id: 'd2' }])
        .mockResolvedValueOnce([{ document_id: 'd3' }]);

      await cleanupService.runOrphanCleanup();

      const after = await collectMetricsMap();
      const orphanAfter = after.get('rag.upload.orphans_cleaned_total');
      expect(getSumValue(orphanAfter, { reason: 'expired' }) - expiredBefore).toBe(2);
      expect(getSumValue(orphanAfter, { reason: 'sqs_delivery_failure' }) - sqsBefore).toBe(1);
    });
  });

  describe('Retrieval Spans, Metrics & PII Guard', () => {
    it('creates rag.query.embed and rag.query.vector_search spans and records metrics without PII attributes', async () => {
      const before = await collectMetricsMap();
      const embedBefore = getHistogramCount(before.get('rag.query.embedding.duration_ms'), {
        provider: 'local',
      });
      const searchBefore = getHistogramCount(before.get('rag.query.vector_search.duration_ms'));
      const chunksBefore = getHistogramCount(
        before.get('rag.query.vector_search.chunks_returned'),
      );

      const startSpanSpy = jest.spyOn(telemetryMetrics.ragTracer, 'startActiveSpan');

      mockPrisma.$queryRaw.mockResolvedValue([
        {
          id: 'chunk-1',
          document_id: 'doc-1',
          content: 'Sensitive chunk content that must not be in span attributes',
          page_number: 1,
          distance: 0.15,
          filename: 'secret.pdf',
        },
      ]);

      const secretQuestion = 'What is the secret salary number?';
      await searchService.searchSimilarChunks(sessionId, secretQuestion);

      const after = await collectMetricsMap();
      expect(
        getHistogramCount(after.get('rag.query.embedding.duration_ms'), { provider: 'local' }) -
          embedBefore,
      ).toBe(1);
      expect(
        getHistogramCount(after.get('rag.query.vector_search.duration_ms')) - searchBefore,
      ).toBe(1);
      expect(
        getHistogramCount(after.get('rag.query.vector_search.chunks_returned')) - chunksBefore,
      ).toBe(1);

      const spanNames = startSpanSpy.mock.calls.map((c) => c[0]);
      expect(spanNames).toContain('rag.query.embed');
      expect(spanNames).toContain('rag.query.vector_search');

      // PII Guard: ensure no span options contain sessionId or user question text
      const serializedCalls = JSON.stringify(startSpanSpy.mock.calls);
      expect(serializedCalls).not.toContain(sessionId);
      expect(serializedCalls).not.toContain(secretQuestion);
    });
  });

  describe('Query SSE Streaming Metrics & Single-Decrement Guard', () => {
    it('records SSE active connections (+1/-1 net 0), rag.llm.generate span, TTFT, stream duration, and token count', async () => {
      const before = await collectMetricsMap();
      const ttftBefore = getHistogramCount(before.get('rag.llm.ttft_ms'));
      const streamDurBefore = getHistogramCount(before.get('rag.llm.stream_duration_ms'));
      const tokensBefore = getSumValue(before.get('rag.llm.tokens_streamed_total'));

      const startSpanSpy = jest.spyOn(telemetryMetrics.ragTracer, 'startActiveSpan');

      mockPrisma.$queryRaw.mockResolvedValue([
        {
          id: 'chunk-1',
          document_id: 'doc-1',
          content: 'Architecture content',
          page_number: 1,
          distance: 0.12,
          filename: 'arch.pdf',
        },
      ]);

      jest
        .spyOn(LocalLlmProvider.prototype, 'streamCompletion')
        .mockImplementation(async function* () {
          yield { token: 'Hello ', done: false };
          yield { token: 'world [1].', done: false };
          yield { done: true };
        });

      const res = await request(app)
        .post('/api/query/search')
        .set('Cookie', [authCookie])
        .set('Accept', 'text/event-stream')
        .send({ query: 'Tell me about architecture', stream: true });

      expect(res.status).toBe(200);

      const after = await collectMetricsMap();
      // Active SSE connections must net back to 0 (incremented once, decremented once)
      expect(
        getSumValue(after.get('rag.sse.active_connections'), { stream_type: 'query' }),
      ).toBe(0);
      expect(getHistogramCount(after.get('rag.llm.ttft_ms')) - ttftBefore).toBe(1);
      expect(getHistogramCount(after.get('rag.llm.stream_duration_ms')) - streamDurBefore).toBe(
        1,
      );
      expect(getSumValue(after.get('rag.llm.tokens_streamed_total')) - tokensBefore).toBe(2);

      const spanNames = startSpanSpy.mock.calls.map((c) => c[0]);
      expect(spanNames).toContain('rag.llm.generate');
    });
  });
});
