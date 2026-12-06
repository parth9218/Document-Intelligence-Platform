import { metrics, trace } from '@opentelemetry/api';

const METER_NAME = 'docintel-api';
const TRACER_NAME = 'docintel-api';

export const meter = metrics.getMeter(METER_NAME);
export const ragTracer = trace.getTracer(TRACER_NAME);

// ---------------------------------------------------------------------------
// SSE & Upload Metrics
// ---------------------------------------------------------------------------

/** Tracks concurrent open SSE streams (`stream_type`: 'progress' | 'query'). */
export const sseActiveConnections = meter.createUpDownCounter('rag.sse.active_connections', {
  description: 'Number of currently active SSE connections',
  unit: '{connection}',
});

/** Tracks batch upload initialization outcomes (`outcome`: 'accepted' | 'quota_exceeded' | 'concurrency_exceeded'). */
export const uploadBatchRequestsTotal = meter.createCounter('rag.upload.batch_requests_total', {
  description: 'Total batch upload initialization requests by outcome',
  unit: '{request}',
});

/** Tracks orphaned upload records cleaned up (`reason`: 'expired' | 'sqs_delivery_failure'). */
export const uploadOrphansCleanedTotal = meter.createCounter('rag.upload.orphans_cleaned_total', {
  description: 'Total orphaned upload records transitioned by cleanup job',
  unit: '{document}',
});

// ---------------------------------------------------------------------------
// Retrieval & LLM Generation Metrics
// ---------------------------------------------------------------------------

/** Duration of query embedding generation (`provider`: 'bedrock' | 'local'). */
export const queryEmbeddingDurationMs = meter.createHistogram('rag.query.embedding.duration_ms', {
  description: 'Duration of query embedding generation in milliseconds',
  unit: 'ms',
});

/** Duration of pgvector cosine similarity search. */
export const queryVectorSearchDurationMs = meter.createHistogram('rag.query.vector_search.duration_ms', {
  description: 'Duration of pgvector cosine similarity search in milliseconds',
  unit: 'ms',
});

/** Number of chunks returned by vector similarity search. */
export const queryVectorSearchChunksReturned = meter.createHistogram(
  'rag.query.vector_search.chunks_returned',
  {
    description: 'Number of chunks returned per vector similarity search',
    unit: '{chunk}',
  },
);

/** Time To First Token from LLM invocation start to first streamed delta. */
export const llmTtftMs = meter.createHistogram('rag.llm.ttft_ms', {
  description: 'LLM Time To First Token in milliseconds',
  unit: 'ms',
});

/** Total duration of LLM streaming completion. */
export const llmStreamDurationMs = meter.createHistogram('rag.llm.stream_duration_ms', {
  description: 'Total duration of LLM streaming response in milliseconds',
  unit: 'ms',
});

/** Total streamed token deltas emitted by the LLM (`provider`, `model`). */
export const llmTokensStreamedTotal = meter.createCounter('rag.llm.tokens_streamed_total', {
  description: 'Total streamed token chunks emitted by the LLM',
  unit: '{token}',
});

// ---------------------------------------------------------------------------
// Citation Grounding Metrics
// ---------------------------------------------------------------------------

/** Total valid `[n]` inline citations verified against retrieved context chunks. */
export const citationsVerifiedTotal = meter.createCounter('rag.citations.verified_total', {
  description: 'Total verified inline citations emitted',
  unit: '{citation}',
});

/** Total out-of-range / hallucinated `[n]` citations stripped from LLM output. */
export const citationsStrippedHallucinatedTotal = meter.createCounter(
  'rag.citations.stripped_hallucinated_total',
  {
    description: 'Total hallucinated out-of-range citations stripped',
    unit: '{citation}',
  },
);
