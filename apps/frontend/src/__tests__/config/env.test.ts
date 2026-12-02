import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  ALLOWED_ENVIRONMENTS,
  getAppEnvironment,
  isDevEnvironment,
  type AppEnvironment,
} from '@/config/env';

describe('env config', () => {
  const originalEnv = process.env.NEXT_PUBLIC_APP_ENV;

  beforeEach(() => {
    delete window.__APP_CONFIG__;
    delete process.env.NEXT_PUBLIC_APP_ENV;
  });

  afterEach(() => {
    delete window.__APP_CONFIG__;
    if (originalEnv !== undefined) {
      process.env.NEXT_PUBLIC_APP_ENV = originalEnv;
    } else {
      delete process.env.NEXT_PUBLIC_APP_ENV;
    }
  });

  it('defines canonical allowed environments', () => {
    expect(ALLOWED_ENVIRONMENTS).toEqual(['local', 'dev', 'stg', 'prod']);
  });

  it('defaults to local when neither runtime nor build-time env is set', () => {
    expect(getAppEnvironment()).toBe('local');
  });

  it('resolves NEXT_PUBLIC_APP_ENV when window.__APP_CONFIG__.APP_ENV is absent', () => {
    process.env.NEXT_PUBLIC_APP_ENV = 'dev';
    expect(getAppEnvironment()).toBe('dev');
  });

  it('prioritizes window.__APP_CONFIG__.APP_ENV over NEXT_PUBLIC_APP_ENV', () => {
    process.env.NEXT_PUBLIC_APP_ENV = 'local';
    window.__APP_CONFIG__ = { APP_ENV: 'prod' };
    expect(getAppEnvironment()).toBe('prod');
  });

  it('accepts all valid environments', () => {
    for (const env of ALLOWED_ENVIRONMENTS) {
      window.__APP_CONFIG__ = { APP_ENV: env };
      expect(getAppEnvironment()).toBe(env);
    }
  });

  it('throws on invalid environment values', () => {
    for (const invalid of ['development', 'production', 'staging', 'qa']) {
      window.__APP_CONFIG__ = { APP_ENV: invalid as AppEnvironment };
      expect(() => getAppEnvironment()).toThrow(/Invalid APP_ENV/);
    }
  });

  it('returns true from isDevEnvironment only for local and dev', () => {
    window.__APP_CONFIG__ = { APP_ENV: 'local' };
    expect(isDevEnvironment()).toBe(true);

    window.__APP_CONFIG__ = { APP_ENV: 'dev' };
    expect(isDevEnvironment()).toBe(true);

    window.__APP_CONFIG__ = { APP_ENV: 'stg' };
    expect(isDevEnvironment()).toBe(false);

    window.__APP_CONFIG__ = { APP_ENV: 'prod' };
    expect(isDevEnvironment()).toBe(false);
  });
});
