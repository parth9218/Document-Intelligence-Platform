import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useAuth } from '@/hooks/useAuth';
import { useAppStore } from '@/store/useAppStore';
import { apiRouting } from '@/config/api-routing';
import * as apiClientModule from '@/lib/api-client';

describe('useAuth hook', () => {
  beforeEach(() => {
    useAppStore.setState({ activeSession: null });
    apiRouting.session = 'api';
    apiRouting.documents = 'api';
    vi.restoreAllMocks();
  });

  it('loads active session successfully on mount', async () => {
    const mockSession = {
      sessionId: 'sess-123',
      createdAt: '2026-01-01T00:00:00Z',
      expiresAt: '2026-01-02T00:00:00Z',
    };
    vi.spyOn(apiClientModule, 'apiClient').mockResolvedValueOnce(mockSession);

    const { result } = renderHook(() => useAuth());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.activeSession).toEqual(mockSession);
    expect(result.current.error).toBeNull();
  });

  it('recovers from 401 UnauthorizedError in api mode by hitting protected endpoint and retrying', async () => {
    const mockSession = {
      sessionId: 'sess-recovered',
      createdAt: '2026-01-01T00:00:00Z',
      expiresAt: '2026-01-02T00:00:00Z',
    };

    const apiSpy = vi
      .spyOn(apiClientModule, 'apiClient')
      .mockRejectedValueOnce(new apiClientModule.UnauthorizedError('Missing cookie'))
      .mockResolvedValueOnce({ documents: [] })
      .mockResolvedValueOnce(mockSession);

    const { result } = renderHook(() => useAuth());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(apiSpy).toHaveBeenCalledTimes(3);
    expect(result.current.activeSession).toEqual(mockSession);
    expect(result.current.error).toBeNull();
  });

  it('sets error and clears session when recovery fails', async () => {
    vi.spyOn(apiClientModule, 'apiClient')
      .mockRejectedValueOnce(new apiClientModule.UnauthorizedError('Missing cookie'))
      .mockRejectedValueOnce(new Error('Network down'));

    const { result } = renderHook(() => useAuth());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.activeSession).toBeNull();
    expect(result.current.error).toBe('Network down');
  });
});
