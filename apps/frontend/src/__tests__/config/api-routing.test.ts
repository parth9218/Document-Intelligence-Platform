import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

describe('api-routing config', () => {
  const originalMode = process.env.NEXT_PUBLIC_API_MODE;

  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    delete window.__APP_CONFIG__;
    delete process.env.NEXT_PUBLIC_API_MODE;
  });

  afterEach(() => {
    localStorage.clear();
    delete window.__APP_CONFIG__;
    if (originalMode !== undefined) {
      process.env.NEXT_PUBLIC_API_MODE = originalMode;
    } else {
      delete process.env.NEXT_PUBLIC_API_MODE;
    }
  });

  it('defaults to hybrid mode and routes all endpoints to mock', async () => {
    const { getDefaultApiMode, apiRouting } = await import('@/config/api-routing');
    expect(getDefaultApiMode()).toBe('hybrid');
    expect(apiRouting).toEqual({
      session: 'mock',
      documents: 'mock',
      progress: 'mock',
      query: 'mock',
    });
  });

  it('prioritizes window.__APP_CONFIG__.API_MODE over NEXT_PUBLIC_API_MODE', async () => {
    process.env.NEXT_PUBLIC_API_MODE = 'mock';
    window.__APP_CONFIG__ = { API_MODE: 'api' };

    const { getDefaultApiMode, apiRouting } = await import('@/config/api-routing');
    expect(getDefaultApiMode()).toBe('api');
    expect(apiRouting).toEqual({
      session: 'api',
      documents: 'api',
      progress: 'api',
      query: 'api',
    });
  });

  it('applies valid localStorage overrides over default routing', async () => {
    window.__APP_CONFIG__ = { API_MODE: 'mock' };
    localStorage.setItem(
      'api_routing_config',
      JSON.stringify({ session: 'api', query: 'api' })
    );

    const { apiRouting } = await import('@/config/api-routing');
    expect(apiRouting).toEqual({
      session: 'api',
      documents: 'mock',
      progress: 'mock',
      query: 'api',
    });
  });

  it('ignores malformed JSON in localStorage without throwing', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('api_routing_config', '{invalid-json');

    const { apiRouting } = await import('@/config/api-routing');
    expect(apiRouting.session).toBe('mock');
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
