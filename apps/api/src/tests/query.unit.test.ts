import request from 'supertest';
import crypto from 'crypto';

const mockPrisma: any = {
  session: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
  $queryRaw: jest.fn(),
};

jest.mock('../db', () => ({
  prisma: mockPrisma,
  pgPool: { connect: jest.fn() },
}));

// Mock @xenova/transformers so LocalEmbeddingProvider unit tests run offline without model downloads
jest.mock('@xenova/transformers', () => ({
  pipeline: jest.fn().mockResolvedValue(async () => ({
    data: new Float32Array(1024).fill(0.05),
  })),
}));

process.env.EMBEDDING_PROVIDER = 'local';
process.env.LLM_PROVIDER = 'local';

import app from '../app';
import { sign } from '../middlewares/session';
import { getEmbeddingProvider } from '../services/embedding.service';
import { getLlmProvider, LocalLlmProvider, CitationValidator, buildPrompt } from '../services/llm.service';
import type { SearchResultChunk } from '../services/search.service';

const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-session-secret-key-change-in-production-12345';
const COOKIE_NAME = 'session_token';

describe('Query Engine, Embeddings & Citation Validation Unit Tests', () => {
  const sessionId = crypto.randomUUID();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const sessionToken = sign(rawToken, SESSION_SECRET);
  const authCookie = `${COOKIE_NAME}=${encodeURIComponent(sessionToken)}`;

  beforeEach(() => {
    jest.clearAllMocks();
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

  describe('Embedding Provider Factory & Provider Modes', () => {
    it('should resolve LocalEmbeddingProvider when EMBEDDING_PROVIDER=local', async () => {
      const provider = getEmbeddingProvider('local');
      const vector = await provider.embedQuery('test search query');
      expect(Array.isArray(vector)).toBe(true);
      expect(vector.length).toBe(1024);
    });

    it('should resolve BedrockEmbeddingProvider when EMBEDDING_PROVIDER=bedrock', () => {
      const provider = getEmbeddingProvider('bedrock');
      expect(provider).toBeDefined();
    });

    it('should throw UnsupportedEmbeddingProviderError for invalid provider name', () => {
      expect(() => getEmbeddingProvider('unsupported_foo')).toThrow("Unsupported embedding provider: 'unsupported_foo'");
    });
  });

  describe('POST /api/query/search Contract Unit Tests', () => {
    it('should return 401 Unauthorized if session token signature is tampered', async () => {
      const tamperedCookie = `${COOKIE_NAME}=${encodeURIComponent(sessionToken + 'tampered')}`;
      const res = await request(app)
        .post('/api/query/search')
        .set('Cookie', [tamperedCookie])
        .send({ query: 'architecture' });

      expect(res.status).toBe(401);
      expect(res.body.error).toBe('Invalid session signature');
    });

    it('should return 400 Bad Request if query request body parameter is missing or empty', async () => {
      const res = await request(app)
        .post('/api/query/search')
        .set('Cookie', [authCookie])
        .send({ query: '' });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_query');
    });

    it('should execute similarity search and return JSON results when stream is not requested', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([
        {
          id: 'chunk-1',
          document_id: 'doc-1',
          content: 'Session A Chunk 1 - Architecture specifications',
          page_number: 1,
          distance: 0.12,
          filename: 'report_a.pdf',
        },
      ]);

      const res = await request(app)
        .post('/api/query/search')
        .set('Cookie', [authCookie])
        .send({ query: 'Architecture specifications' });

      expect(res.status).toBe(200);
      expect(res.body.query).toBe('Architecture specifications');
      expect(res.body.results).toHaveLength(1);
      expect(res.body.results[0]).toMatchObject({
        filename: 'report_a.pdf',
        pageNumber: 1,
        distance: 0.12,
      });
      expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('should stream SSE response contract when Accept is text/event-stream or stream is true', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([
        {
          id: 'chunk-1',
          document_id: 'doc-1',
          content: 'Session A Chunk 1 - Architecture specifications',
          page_number: 1,
          distance: 0.12,
          filename: 'report_a.pdf',
        },
      ]);

      const streamSpy = jest
        .spyOn(LocalLlmProvider.prototype, 'streamCompletion')
        .mockImplementation(async function* () {
          yield { token: 'Based on the specifications [', done: false };
          yield { token: '1], the system is decoupled.', done: false };
          yield { done: true };
        });

      const res = await request(app)
        .post('/api/query/search')
        .set('Cookie', [authCookie])
        .set('Accept', 'text/event-stream')
        .send({ query: 'Architecture specifications', stream: true });

      expect(streamSpy).toHaveBeenCalledTimes(1);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/event-stream');
      expect(res.text).toContain('event: context');
      expect(res.text).toContain('event: token');
      expect(res.text).toContain('event: citation');
      expect(res.text).toContain('event: done');

      const citationMatch = res.text.match(/event: citation\ndata: (\{.*?\})/);
      expect(citationMatch).not.toBeNull();
      const citationData = JSON.parse(citationMatch![1]);
      expect(citationData).toHaveProperty('index', 1);
      expect(citationData).toHaveProperty('filename', 'report_a.pdf');
      expect(citationData).toHaveProperty('pageNumber', 1);
    });

    it('should stream friendly fallback token when 0 chunks are retrieved', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([]);

      const res = await request(app)
        .post('/api/query/search')
        .set('Cookie', [authCookie])
        .send({ query: 'Unmatched topic', stream: true });

      expect(res.status).toBe(200);
      expect(res.text).toContain('event: context');
      expect(res.text).toContain("couldn't find any relevant information");
      expect(res.text).toContain('event: done');
    });
  });

  describe('LLM Provider & Citation Validation Unit Tests', () => {
    describe('LLM Provider Factory', () => {
      it('should resolve LocalLlmProvider for provider=local', () => {
        const provider = getLlmProvider('local');
        expect(provider).toBeDefined();
      });

      it('should resolve BedrockLlmProvider for provider=bedrock', () => {
        const provider = getLlmProvider('bedrock');
        expect(provider).toBeDefined();
      });

      it('should throw UnsupportedLlmProviderError for unrecognised provider', () => {
        expect(() => getLlmProvider('openai')).toThrow("Unsupported LLM provider: 'openai'");
      });
    });

    describe('buildPrompt', () => {
      const mockChunks: SearchResultChunk[] = [
        { id: 'c1', documentId: 'd1', content: 'Architecture overview content.', pageNumber: 1, distance: 0.1, filename: 'design.pdf' },
        { id: 'c2', documentId: 'd2', content: 'Database schema details.', pageNumber: 5, distance: 0.2, filename: 'schema.pdf' },
      ];

      it('should label each chunk with sequential bracket index', () => {
        const { userMessage } = buildPrompt('What is the architecture?', mockChunks);
        expect(userMessage).toContain('[1]');
        expect(userMessage).toContain('[2]');
        expect(userMessage).toContain('design.pdf');
        expect(userMessage).toContain('schema.pdf');
      });

      it('should include the user query in the user message', () => {
        const { userMessage } = buildPrompt('What is the architecture?', mockChunks);
        expect(userMessage).toContain('What is the architecture?');
      });

      it('should instruct the model to cite sources in the system prompt', () => {
        const { systemPrompt } = buildPrompt('Any question', mockChunks);
        expect(systemPrompt.toLowerCase()).toContain('cite');
        expect(systemPrompt.toLowerCase()).toContain('context');
      });
    });

    describe('CitationValidator', () => {
      const mockChunks: SearchResultChunk[] = [
        { id: 'c1', documentId: 'd1', content: 'chunk 1', pageNumber: 2, distance: 0.1, filename: 'report.pdf' },
        { id: 'c2', documentId: 'd2', content: 'chunk 2', pageNumber: 7, distance: 0.2, filename: 'design.pdf' },
      ];

      it('should extract a valid citation and return its metadata', () => {
        const validator = new CitationValidator(mockChunks);
        const { cleanToken, newCitations } = validator.extractAndValidate('According to [1] this is true.');
        expect(cleanToken).toContain('[1]');
        expect(newCitations).toHaveLength(1);
        expect(newCitations[0]).toMatchObject({ index: 1, filename: 'report.pdf', pageNumber: 2 });
      });

      it('should extract multiple citations from a single token', () => {
        const validator = new CitationValidator(mockChunks);
        const { newCitations } = validator.extractAndValidate('[1] says one thing and [2] says another.');
        expect(newCitations).toHaveLength(2);
        expect(newCitations.map((c) => c.index)).toEqual([1, 2]);
      });

      it('should strip hallucinated citation indexes beyond chunk count', () => {
        const validator = new CitationValidator(mockChunks);
        const { cleanToken, newCitations } = validator.extractAndValidate('As stated in [99] some claim.');
        expect(cleanToken).not.toContain('[99]');
        expect(newCitations).toHaveLength(0);
      });

      it('should strip zero-index hallucinated citation', () => {
        const validator = new CitationValidator(mockChunks);
        const { cleanToken, newCitations } = validator.extractAndValidate('Claim [0] is invalid.');
        expect(cleanToken).not.toContain('[0]');
        expect(newCitations).toHaveLength(0);
      });

      it('should deduplicate citations emitted in previous calls', () => {
        const validator = new CitationValidator(mockChunks);
        validator.extractAndValidate('First mention [1].');
        const { newCitations } = validator.extractAndValidate('Second mention [1] again.');
        expect(newCitations).toHaveLength(0);
      });

      it('should pass through token text with valid citations unchanged', () => {
        const validator = new CitationValidator(mockChunks);
        const { cleanToken } = validator.extractAndValidate('Text with [1] reference.');
        expect(cleanToken).toBe('Text with [1] reference.');
      });

      it('should buffer and validate citations split across multiple streamed tokens', () => {
        const validator = new CitationValidator(mockChunks);
        const part1 = validator.extractAndValidate('See [');
        expect(part1.cleanToken).toBe('See ');
        expect(part1.newCitations).toHaveLength(0);

        const part2 = validator.extractAndValidate('1');
        expect(part2.cleanToken).toBe('');
        expect(part2.newCitations).toHaveLength(0);

        const part3 = validator.extractAndValidate('] for details.');
        expect(part3.cleanToken).toBe('[1] for details.');
        expect(part3.newCitations).toHaveLength(1);
        expect(part3.newCitations[0]).toMatchObject({ index: 1, filename: 'report.pdf', pageNumber: 2 });
      });

      it('should buffer and strip hallucinated citations split across multiple streamed tokens', () => {
        const validator = new CitationValidator(mockChunks);
        const part1 = validator.extractAndValidate('Claim [');
        expect(part1.cleanToken).toBe('Claim ');

        const part2 = validator.extractAndValidate('99] is false.');
        expect(part2.cleanToken).toBe(' is false.');
        expect(part2.newCitations).toHaveLength(0);
      });

      it('should flush trailing unclosed bracket at end of stream', () => {
        const validator = new CitationValidator(mockChunks);
        const part1 = validator.extractAndValidate('Array syntax [');
        expect(part1.cleanToken).toBe('Array syntax ');

        const flushed = validator.flush();
        expect(flushed.cleanToken).toBe('[');
        expect(flushed.newCitations).toHaveLength(0);
      });
    });
  });
});
