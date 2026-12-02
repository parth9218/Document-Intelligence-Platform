import request from 'supertest';
import crypto from 'crypto';
import { EventEmitter } from 'events';

const mockPgClient = new EventEmitter() as EventEmitter & {
  query: jest.Mock;
  release: jest.Mock;
};
mockPgClient.query = jest.fn().mockResolvedValue({});
mockPgClient.release = jest.fn();

const mockPgPool = {
  connect: jest.fn().mockResolvedValue(mockPgClient),
};

const mockPrisma: any = {
  session: {
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  document: {
    aggregate: jest.fn(),
    create: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  processingJob: {
    count: jest.fn(),
    create: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  $transaction: jest.fn(async (arg: any) => {
    if (typeof arg === 'function') {
      return arg(mockPrisma);
    }
    return Promise.all(arg);
  }),
};

jest.mock('../db', () => ({
  prisma: mockPrisma,
  pgPool: mockPgPool,
}));

jest.mock('@aws-sdk/s3-presigned-post', () => ({
  createPresignedPost: jest.fn().mockImplementation(async (_client: any, params: any) => ({
    url: 'https://s3.us-east-1.amazonaws.com/documents-bucket',
    fields: {
      key: params.Key,
      'Content-Type': params.Fields['Content-Type'],
      policy: 'mock-policy',
      'x-amz-signature': 'mock-signature',
    },
  })),
}));

import app from '../app';
import { sign } from '../middlewares/session';
import { runCleanupJob } from '../jobs/cleanup';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';

const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-session-secret-key-change-in-production-12345';
const COOKIE_NAME = 'session_token';

describe('Document Upload & Tracking Unit Tests', () => {
  const sessionId = crypto.randomUUID();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const sessionToken = sign(rawToken, SESSION_SECRET);
  const authCookie = `${COOKIE_NAME}=${encodeURIComponent(sessionToken)}`;

  beforeEach(() => {
    jest.clearAllMocks();
    mockPgClient.removeAllListeners();
    mockPgClient.query.mockResolvedValue({});
    mockPgPool.connect.mockResolvedValue(mockPgClient);
    mockPrisma.$transaction.mockImplementation(async (arg: any) => {
      if (typeof arg === 'function') {
        return arg(mockPrisma);
      }
      return Promise.all(arg);
    });
    (createPresignedPost as jest.Mock).mockImplementation(async (_client: any, params: any) => ({
      url: 'https://s3.us-east-1.amazonaws.com/documents-bucket',
      fields: {
        key: params.Key,
        'Content-Type': params.Fields['Content-Type'],
        policy: 'mock-policy',
        'x-amz-signature': 'mock-signature',
      },
    }));

    // Default authenticated session
    const activeSession = {
      id: sessionId,
      session_token: sessionToken,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
      created_at: new Date(),
      last_active_at: new Date(),
    };
    mockPrisma.session.findUnique.mockResolvedValue(activeSession);
    mockPrisma.session.update.mockResolvedValue(activeSession);
  });

  describe('POST /api/documents - Batch Initialization', () => {
    it('should initialize valid files and return ready status with presigned fields', async () => {
      mockPrisma.processingJob.count.mockResolvedValue(0);
      mockPrisma.document.aggregate.mockResolvedValue({ _sum: { file_size_bytes: BigInt(0) } });

      const payload = {
        documents: [
          { filename: 'doc1.pdf', mimeType: 'application/pdf', fileSizeBytes: 1024 },
          { filename: 'doc2.txt', mimeType: 'text/plain', fileSizeBytes: 2048 },
        ],
      };

      const response = await request(app)
        .post('/api/documents')
        .set('Cookie', authCookie)
        .send(payload);

      expect(response.status).toBe(200);
      expect(response.body.results).toHaveLength(2);

      const [res1, res2] = response.body.results;
      expect(res1.status).toBe('ready');
      expect(res1.filename).toBe('doc1.pdf');
      expect(res1.documentId).toBeDefined();
      expect(res1.uploadUrl).toBeDefined();
      expect(res1.uploadFields).toBeDefined();
      expect(res1.s3Key).toBe(`sessions/${sessionId}/documents/${res1.documentId}/original`);

      expect(res2.status).toBe('ready');
      expect(res2.filename).toBe('doc2.txt');

      expect(mockPrisma.document.create).toHaveBeenCalledTimes(2);
      expect(mockPrisma.processingJob.create).toHaveBeenCalledTimes(2);
    });

    it('should reject invalid files in Tier 1 per-file validation and keep overall HTTP 200', async () => {
      mockPrisma.processingJob.count.mockResolvedValue(0);
      mockPrisma.document.aggregate.mockResolvedValue({ _sum: { file_size_bytes: BigInt(0) } });

      const payload = {
        documents: [
          { filename: 'invalid_mime.png', mimeType: 'image/png', fileSizeBytes: 1024 },
          { filename: 'too_large.pdf', mimeType: 'application/pdf', fileSizeBytes: 10 * 1024 * 1024 },
          { filename: 'too_small.pdf', mimeType: 'application/pdf', fileSizeBytes: 0 },
          { filename: 'valid.pdf', mimeType: 'application/pdf', fileSizeBytes: 500 },
        ],
      };

      const response = await request(app)
        .post('/api/documents')
        .set('Cookie', authCookie)
        .send(payload);

      expect(response.status).toBe(200);
      expect(response.body.results).toHaveLength(4);

      const [res1, res2, res3, res4] = response.body.results;
      expect(res1).toMatchObject({ status: 'rejected', error: 'invalid_mime_type' });
      expect(res2).toMatchObject({ status: 'rejected', error: 'file_too_large' });
      expect(res3).toMatchObject({ status: 'rejected', error: 'file_too_large' });
      expect(res4.status).toBe('ready');

      expect(mockPrisma.document.create).toHaveBeenCalledTimes(1);
    });

    it('should return HTTP 429 when batch-level upload concurrency limit is exceeded', async () => {
      mockPrisma.processingJob.count.mockResolvedValue(5);

      const payload = {
        documents: [{ filename: 'new.pdf', mimeType: 'application/pdf', fileSizeBytes: 1024 }],
      };

      const response = await request(app)
        .post('/api/documents')
        .set('Cookie', authCookie)
        .send(payload);

      expect(response.status).toBe(429);
      expect(response.body.error).toBe('concurrency_limit_exceeded');
      expect(mockPrisma.document.create).not.toHaveBeenCalled();
    });

    it('should return HTTP 400 when batch-level storage quota is exceeded', async () => {
      mockPrisma.processingJob.count.mockResolvedValue(1);
      mockPrisma.document.aggregate.mockResolvedValue({
        _sum: { file_size_bytes: BigInt(48 * 1024 * 1024) },
      });

      const payload = {
        documents: [{ filename: 'extra.pdf', mimeType: 'application/pdf', fileSizeBytes: 4 * 1024 * 1024 }],
      };

      const response = await request(app)
        .post('/api/documents')
        .set('Cookie', authCookie)
        .send(payload);

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('storage_quota_exceeded');
      expect(mockPrisma.document.create).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/documents/:id/confirm-upload', () => {
    it('should transition document and job statuses atomically to uploaded', async () => {
      const docId = crypto.randomUUID();
      mockPrisma.document.findUnique.mockResolvedValue({
        id: docId,
        session_id: sessionId,
        status: 'pending_upload',
        processing_job: { status: 'pending_upload' },
      });

      const response = await request(app)
        .post(`/api/documents/${docId}/confirm-upload`)
        .set('Cookie', authCookie);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: 'uploaded' });
      expect(mockPrisma.document.update).toHaveBeenCalledWith({
        where: { id: docId },
        data: { status: 'uploaded' },
      });
      expect(mockPrisma.processingJob.update).toHaveBeenCalledWith({
        where: { document_id: docId },
        data: { status: 'uploaded' },
      });
    });

    it('should return HTTP 404 if document does not exist or belongs to another session', async () => {
      const fakeId = crypto.randomUUID();
      mockPrisma.document.findUnique.mockResolvedValueOnce(null);

      const res1 = await request(app)
        .post(`/api/documents/${fakeId}/confirm-upload`)
        .set('Cookie', authCookie);
      expect(res1.status).toBe(404);

      const otherDocId = crypto.randomUUID();
      mockPrisma.document.findUnique.mockResolvedValueOnce({
        id: otherDocId,
        session_id: crypto.randomUUID(),
        status: 'pending_upload',
        processing_job: { status: 'pending_upload' },
      });

      const res2 = await request(app)
        .post(`/api/documents/${otherDocId}/confirm-upload`)
        .set('Cookie', authCookie);
      expect(res2.status).toBe(404);
    });

    it('should return HTTP 200 and be idempotent if document upload is already confirmed or processing', async () => {
      const docId = crypto.randomUUID();
      mockPrisma.document.findUnique.mockResolvedValue({
        id: docId,
        session_id: sessionId,
        status: 'downloading',
        processing_job: { status: 'downloading' },
      });

      const response = await request(app)
        .post(`/api/documents/${docId}/confirm-upload`)
        .set('Cookie', authCookie);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: 'uploaded' });
      expect(mockPrisma.document.update).not.toHaveBeenCalled();
    });

    it('should return HTTP 409 Conflict if document is expired or cancelled', async () => {
      const expiredDocId = crypto.randomUUID();
      mockPrisma.document.findUnique.mockResolvedValueOnce({
        id: expiredDocId,
        session_id: sessionId,
        status: 'expired',
        processing_job: { status: 'expired' },
      });

      const resExpired = await request(app)
        .post(`/api/documents/${expiredDocId}/confirm-upload`)
        .set('Cookie', authCookie);
      expect(resExpired.status).toBe(409);
      expect(resExpired.body.error).toBe('already_confirmed');

      const cancelledDocId = crypto.randomUUID();
      mockPrisma.document.findUnique.mockResolvedValueOnce({
        id: cancelledDocId,
        session_id: sessionId,
        status: 'cancelled',
        processing_job: { status: 'cancelled' },
      });

      const resCancelled = await request(app)
        .post(`/api/documents/${cancelledDocId}/confirm-upload`)
        .set('Cookie', authCookie);
      expect(resCancelled.status).toBe(409);
      expect(resCancelled.body.error).toBe('already_confirmed');
    });
  });

  describe('GET /api/documents/status - Session status polling fallback', () => {
    it('should return empty list when session has no documents', async () => {
      mockPrisma.document.findMany.mockResolvedValue([]);

      const response = await request(app)
        .get('/api/documents/status')
        .set('Cookie', authCookie);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ documents: [] });
    });

    it('should return list of all documents for session with correct schemas', async () => {
      const docId = crypto.randomUUID();
      const createdAt = new Date();
      mockPrisma.document.findMany.mockResolvedValue([
        {
          id: docId,
          filename: 'status.pdf',
          mime_type: 'application/pdf',
          file_size_bytes: BigInt(100),
          status: 'embedding',
          created_at: createdAt,
          processing_job: {
            status: 'embedding',
            progress_pct: 60,
            processed_chunks: 6,
            total_chunks: 10,
            error_code: null,
            error_message: null,
          },
        },
      ]);

      const response = await request(app)
        .get('/api/documents/status')
        .set('Cookie', authCookie);

      expect(response.status).toBe(200);
      expect(response.body.documents).toHaveLength(1);
      expect(response.body.documents[0]).toMatchObject({
        documentId: docId,
        filename: 'status.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 100,
        status: 'embedding',
        progressPct: 60,
        processedChunks: 6,
        totalChunks: 10,
        errorCode: null,
        errorMessage: null,
      });
    });
  });

  describe('GET /api/documents/progress - Session SSE stream', () => {
    it('should establish SSE, send event: snapshot, and stream event: update on PG notification', async () => {
      const docId = crypto.randomUUID();
      const createdAt = new Date();
      mockPrisma.document.findMany.mockResolvedValue([
        {
          id: docId,
          filename: 'progress.pdf',
          mime_type: 'application/pdf',
          file_size_bytes: BigInt(100),
          status: 'downloading',
          created_at: createdAt,
          processing_job: {
            status: 'downloading',
            progress_pct: 10,
            processed_chunks: 1,
            total_chunks: 10,
            error_code: null,
            error_message: null,
          },
        },
      ]);

      const http = require('http');
      const server = http.createServer(app);
      const port = await new Promise<number>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
      });

      let responseText = '';
      let responseHeaders: any;
      const expectedChannel = `progress_${sessionId.replace(/-/g, '_')}`;

      await new Promise<void>((resolve, reject) => {
        const req = http.get(
          {
            hostname: '127.0.0.1',
            port,
            path: '/api/documents/progress',
            headers: {
              Cookie: authCookie,
              Accept: 'text/event-stream',
            },
          },
          (res: any) => {
            responseHeaders = res.headers;
            res.on('data', (chunk: any) => {
              responseText += chunk.toString();

              if (responseText.includes('event: snapshot') && !responseText.includes('event: update')) {
                mockPgClient.emit('notification', {
                  channel: expectedChannel,
                  payload: JSON.stringify({
                    document_id: docId,
                    status: 'extracting',
                    progress_pct: 50,
                    processed_chunks: 5,
                    total_chunks: 10,
                    error_code: null,
                    error_message: null,
                  }),
                });
              }

              if (responseText.includes('event: snapshot') && responseText.includes('event: update')) {
                req.destroy();
                server.close(() => resolve());
              }
            });
          }
        );

        req.on('error', () => {
          server.close(() => resolve());
        });

        setTimeout(() => {
          req.destroy();
          server.close(() => reject(new Error('SSE unit test timed out')));
        }, 3000);
      });

      expect(responseHeaders['content-type']).toContain('text/event-stream');
      expect(mockPgClient.query).toHaveBeenCalledWith(`LISTEN ${expectedChannel}`);
      expect(responseText).toContain('event: snapshot');
      expect(responseText).toContain('progress.pdf');
      expect(responseText).toContain('event: update');
      expect(responseText).toContain('extracting');
      expect(responseText).toContain('"fileSizeBytes":100');
    });
  });

  describe('Cleanup Job: Orphan Record Management', () => {
    it('should expire pending uploads older than 30 minutes and fail stuck uploads older than 10 minutes', async () => {
      const expiredDocId = crypto.randomUUID();
      const stuckDocId = crypto.randomUUID();

      mockPrisma.processingJob.findMany
        .mockResolvedValueOnce([{ document_id: expiredDocId }])
        .mockResolvedValueOnce([{ document_id: stuckDocId }]);

      await runCleanupJob();

      expect(mockPrisma.document.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [expiredDocId] } },
        data: { status: 'expired' },
      });
      expect(mockPrisma.processingJob.updateMany).toHaveBeenCalledWith({
        where: { document_id: { in: [expiredDocId] } },
        data: { status: 'expired' },
      });

      expect(mockPrisma.document.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [stuckDocId] } },
        data: { status: 'failed' },
      });
      expect(mockPrisma.processingJob.updateMany).toHaveBeenCalledWith({
        where: { document_id: { in: [stuckDocId] } },
        data: {
          status: 'failed',
          error_code: 'sqs_delivery_failure',
          error_message: 'SQS delivery confirmation timed out. Processing failed to start.',
        },
      });
    });
  });
});
