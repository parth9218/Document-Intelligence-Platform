export const ALLOWED_ENVIRONMENTS = ['local', 'dev', 'stg', 'prod'] as const;
export type AppEnvironment = (typeof ALLOWED_ENVIRONMENTS)[number];

const rawNodeEnv = process.env.NODE_ENV || 'local';
if (!ALLOWED_ENVIRONMENTS.includes(rawNodeEnv as AppEnvironment)) {
  throw new Error(
    `Invalid NODE_ENV: '${rawNodeEnv}'. Accepted values are: ${ALLOWED_ENVIRONMENTS.join(', ')}.`
  );
}
const nodeEnv: AppEnvironment = rawNodeEnv as AppEnvironment;

if (nodeEnv === 'local') {
  // Lazy-load dotenv only in local dev/test; cloud images omit devDependencies
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  require('dotenv').config();
}

const defaultAiProvider = nodeEnv === 'local' ? 'local' : 'bedrock';
const embeddingProvider = process.env.EMBEDDING_PROVIDER || defaultAiProvider;
const llmProvider = process.env.LLM_PROVIDER || defaultAiProvider;

export const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  nodeEnv,
  sessionSecret: process.env.SESSION_SECRET || 'dev-session-secret-key-change-in-production-12345',
  
  aws: {
    region: process.env.AWS_REGION || 'us-east-1',
    accessKeyId: process.env.AWS_ACCESS_KEY_ID || 'mock',
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'mock',
    s3Bucket: process.env.S3_BUCKET || 'documents-bucket',
    endpointUrl: process.env.AWS_ENDPOINT_URL || (nodeEnv !== 'local' ? undefined : 'http://localhost:4566'),
  },
  db: {
    // databaseUrl is required only when iamAuthEnabled is false.
    databaseUrl: process.env.DATABASE_URL || "",
    iamAuthEnabled: process.env.DB_IAM_AUTH_ENABLED === 'true' || false,
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432', 10),
    database: process.env.DB_NAME || 'documents-db',
    user: process.env.DB_USER || 'postgres',
    ssl: process.env.DB_SSL === 'true' || false,
  },
  limits: {
    // Max file upload size: 5 MB (5,242,880 bytes)
    fileSizeMinBytes: 1,
    fileSizeMaxBytes: 5242880,
    
    // Cumulative storage limit: 50 MB (52,428,800 bytes)
    storageQuotaMaxBytes: 52428800,
    
    // Maximum active uploads/processing files per session: 5
    concurrencyMaxJobs: 5,
    
    // Presigned post TTL: 5 minutes (300 seconds)
    presignedPostExpiresSeconds: 300,
  },

  cleanup: {
    // Expire uploads that are never uploaded after 30 minutes
    expireNeverUploadedTimeoutMs: 30 * 60 * 1000,
    
    // Fail uploads stuck in 'uploaded' after 10 minutes (SQS delivery failure)
    failStuckUploadsTimeoutMs: 10 * 60 * 1000,
    
    // Cleanup polling interval: 5 minutes
    intervalMs: 5 * 60 * 1000,
  },

  cookies: {
    name: 'session_token',
    // 24 hours sliding window expiration
    maxAgeMs: 24 * 60 * 60 * 1000,
  },

  cors: {
    // Non-local (dev, stg, prod): the exact frontend origin allowed to make credentialed requests.
    // In local mode, the request Origin is reflected dynamically — this value is ignored.
    allowedOrigin: process.env.CORS_ALLOWED_ORIGIN || '',
  },
  similarity: {
    topK: parseInt(process.env.TOP_K || '5', 10),
    distanceThreshold: parseFloat(process.env.SIMILARITY_DISTANCE_THRESHOLD || '0.5'),
  },
  embeddings: {
    // Provider selection: 'bedrock' (AWS Bedrock Titan V2) or 'local' (Local model via @xenova/transformers)
    provider: embeddingProvider,
    // Single EMBEDDING_MODEL variable used by the active provider
    model: process.env.EMBEDDING_MODEL || (embeddingProvider === 'local' ? 'Xenova/e5-large-v2' : 'amazon.titan-embed-text-v2:0'),
  },
  llm: {
    // Provider selection: 'bedrock' (AWS Bedrock Claude) or 'local' (Ollama via Docker)
    provider: llmProvider,
    model: process.env.LLM_MODEL || (llmProvider === 'local' ? 'llama3.2' : 'anthropic.claude-3-5-sonnet-20241022-v1:0'),
    endpoint: process.env.LLM_ENDPOINT || 'http://localhost:11434',
    topP: process.env.LLM_TOP_P || 0.9,
    topK: process.env.LLM_TOP_K || 20,
    temperature: process.env.LLM_TEMPERATURE || 0.7,
    // Maximum output tokens for the LLM response
    maxTokens: parseInt(process.env.LLM_MAX_TOKENS || '1024', 10),
  },

  // When true, logger.error() includes the full stack trace and the Winston
  // log level is lowered to 'debug'. Set DEBUG_LOG=true to enable.
  debugLog: process.env.DEBUG_LOG === 'true',

  otel: {
    disabled: process.env.OTEL_SDK_DISABLED === 'true',
    serviceName: process.env.OTEL_SERVICE_NAME || 'docintel-api',
    endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4317',
    protocol: process.env.OTEL_EXPORTER_OTLP_PROTOCOL || 'grpc',
  },
};
