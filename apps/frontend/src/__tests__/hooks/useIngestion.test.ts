import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useIngestion } from '@/hooks/useIngestion';
import { useAppStore } from '@/store/useAppStore';
import * as sseClientModule from '@/lib/sse-client';
import * as apiClientModule from '@/lib/api-client';
import type { DocumentStatusObject } from '@/types/api';

const makeDoc = (id: string, status: DocumentStatusObject['status']): DocumentStatusObject => ({
  documentId: id,
  filename: `${id}.pdf`,
  mimeType: 'application/pdf',
  fileSizeBytes: 512,
  status,
  progressPct: status === 'completed' ? 100 : 25,
  processedChunks: 0,
  totalChunks: null,
  errorCode: null,
  errorMessage: null,
  createdAt: '2026-01-01T00:00:00Z',
});

describe('useIngestion hook', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useAppStore.setState({
      documentRegistry: {},
      localProgressQueue: {},
    });
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('syncs snapshot and update SSE events and closes when all documents are terminal', () => {
    let capturedOptions: sseClientModule.SSEConnectionOptions = {};
    const closeMock = vi.fn();

    vi.spyOn(sseClientModule, 'connectToProgressSSE').mockImplementation((opts = {}) => {
      capturedOptions = opts;
      return { close: closeMock } as unknown as EventSource;
    });

    const { result } = renderHook(() => useIngestion());
    expect(result.current.isConnected).toBe(true);

    act(() => {
      capturedOptions.onSnapshot?.([makeDoc('d1', 'extracting')]);
    });
    expect(useAppStore.getState().documentRegistry['d1']?.status).toBe('extracting');

    act(() => {
      capturedOptions.onUpdate?.(makeDoc('d1', 'completed'));
    });
    expect(useAppStore.getState().documentRegistry['d1']?.status).toBe('completed');
    expect(closeMock).toHaveBeenCalled();
  });

  it('falls back to 3-second polling on SSE error and stops polling on snapshot', async () => {
    let capturedOptions: sseClientModule.SSEConnectionOptions = {};
    const closeMock = vi.fn();

    vi.spyOn(sseClientModule, 'connectToProgressSSE').mockImplementation((opts = {}) => {
      capturedOptions = opts;
      return { close: closeMock } as unknown as EventSource;
    });

    const apiSpy = vi
      .spyOn(apiClientModule, 'apiClient')
      .mockResolvedValue({ documents: [makeDoc('d1', 'embedding')] });

    const { result } = renderHook(() => useIngestion());

    await act(async () => {
      capturedOptions.onError?.(new Event('error'));
      await Promise.resolve();
    });

    expect(result.current.isPolling).toBe(true);
    expect(apiSpy).toHaveBeenCalledWith('documents', '/api/documents/status');

    await act(async () => {
      vi.advanceTimersByTime(3000);
      await Promise.resolve();
    });
    expect(apiSpy).toHaveBeenCalledTimes(2);

    act(() => {
      capturedOptions.onSnapshot?.([makeDoc('d1', 'completed')]);
    });
    expect(result.current.isPolling).toBe(false);
  });
});
