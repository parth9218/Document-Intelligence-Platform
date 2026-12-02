import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.reject(new Error('Unexpected unmocked fetch() call in unit test'))
    )
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
