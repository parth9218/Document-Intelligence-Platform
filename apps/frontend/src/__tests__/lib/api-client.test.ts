import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  apiClient,
  getBackendUrl,
  getEndpointUrl,
  ApiError,
  UnauthorizedError,
  StorageQuotaExceededError,
  RateLimitExceededError,
  ConcurrencyLimitExceededError,
} from '@/lib/api-client';
import { apiRouting } from '@/config/api-routing';

describe('api-client', () => {
  const originalUrl = process.env.NEXT_PUBLIC_API_URL;
  const originalRouting = { ...apiRouting };

  beforeEach(() => {
    delete window.__APP_CONFIG__;
    delete process.env.NEXT_PUBLIC_API_URL;
    Object.assign(apiRouting, originalRouting);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    delete window.__APP_CONFIG__;
    if (originalUrl !== undefined) {
      process.env.NEXT_PUBLIC_API_URL = originalUrl;
    } else {
      delete process.env.NEXT_PUBLIC_API_URL;
    }
    Object.assign(apiRouting, originalRouting);
  });

  describe('getBackendUrl', () => {
    it('prioritizes window.__APP_CONFIG__.API_URL over env and default', () => {
      process.env.NEXT_PUBLIC_API_URL = 'https://env.example.com';
      window.__APP_CONFIG__ = { API_URL: 'https://runtime.example.com' };
      expect(getBackendUrl()).toBe('https://runtime.example.com');
    });

    it('falls back to NEXT_PUBLIC_API_URL then localhost:3000', () => {
      process.env.NEXT_PUBLIC_API_URL = 'https://env.example.com';
      expect(getBackendUrl()).toBe('https://env.example.com');

      delete process.env.NEXT_PUBLIC_API_URL;
      expect(getBackendUrl()).toBe('http://localhost:3000');
    });
  });

  describe('getEndpointUrl', () => {
    it('returns full URL in api mode and relative path in mock mode', () => {
      window.__APP_CONFIG__ = { API_URL: 'https://api.example.com' };
      apiRouting.session = 'api';
      apiRouting.documents = 'mock';

      expect(getEndpointUrl('session', '/api/session')).toBe('https://api.example.com/api/session');
      expect(getEndpointUrl('documents', '/api/documents')).toBe('/api/documents');
    });
  });

  describe('apiClient', () => {
    it('sends credentials: include and JSON Content-Type by default', async () => {
      apiRouting.session = 'mock';
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ sessionId: 'abc' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );

      const data = await apiClient<{ sessionId: string }>('session', '/api/session');
      expect(data).toEqual({ sessionId: 'abc' });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [, init] = fetchMock.mock.calls[0];
      expect(init?.credentials).toBe('include');
      expect((init?.headers as Headers).get('Content-Type')).toBe('application/json');
    });

    it('returns empty object on 204 No Content', async () => {
      apiRouting.documents = 'mock';
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));

      const res = await apiClient('documents', '/api/documents/1/confirm-upload', { method: 'POST' });
      expect(res).toEqual({});
    });

    it('maps error status codes and error keys to typed ApiError subclasses', async () => {
      apiRouting.documents = 'mock';

      const cases: Array<{ status: number; body: Record<string, string>; expected: unknown }> = [
        { status: 401, body: { error: 'unauthorized', message: 'Invalid cookie' }, expected: UnauthorizedError },
        {
          status: 400,
          body: { error: 'storage_quota_exceeded', message: '50MB exceeded' },
          expected: StorageQuotaExceededError,
        },
        {
          status: 429,
          body: { error: 'concurrency_limit_exceeded', message: 'Max 5 uploads' },
          expected: ConcurrencyLimitExceededError,
        },
        {
          status: 429,
          body: { error: 'rate_limit_exceeded', message: 'Too many requests' },
          expected: RateLimitExceededError,
        },
        { status: 500, body: { error: 'internal_error', message: 'Server error' }, expected: ApiError },
      ];

      for (const testCase of cases) {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
          new Response(JSON.stringify(testCase.body), {
            status: testCase.status,
            headers: { 'Content-Type': 'application/json' },
          })
        );

        await expect(apiClient('documents', '/api/documents')).rejects.toBeInstanceOf(
          testCase.expected as new (...args: never[]) => Error
        );
      }
    });
  });
});
