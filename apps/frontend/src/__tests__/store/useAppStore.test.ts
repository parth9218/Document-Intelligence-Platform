import { describe, it, expect, beforeEach } from 'vitest';
import { useAppStore } from '@/store/useAppStore';
import type { DocumentStatusObject, ChatMessage } from '@/types/api';

const makeDoc = (id: string, status: DocumentStatusObject['status'] = 'uploaded'): DocumentStatusObject => ({
  documentId: id,
  filename: `${id}.pdf`,
  mimeType: 'application/pdf',
  fileSizeBytes: 1024,
  status,
  progressPct: 0,
  processedChunks: 0,
  totalChunks: null,
  errorCode: null,
  errorMessage: null,
  createdAt: '2026-01-01T00:00:00Z',
});

describe('useAppStore', () => {
  beforeEach(() => {
    localStorage.clear();
    useAppStore.setState({
      activeSession: null,
      documentRegistry: {},
      localProgressQueue: {},
      chatMessages: [],
      sidebarCollapsed: false,
      themeMode: 'system',
    });
  });

  it('manages session state', () => {
    const session = {
      sessionId: 'sess-1',
      createdAt: '2026-01-01T00:00:00Z',
      expiresAt: '2026-01-02T00:00:00Z',
    };
    useAppStore.getState().setActiveSession(session);
    expect(useAppStore.getState().activeSession).toEqual(session);
  });

  it('manages documentRegistry CRUD actions', () => {
    const doc1 = makeDoc('doc-1');
    const doc2 = makeDoc('doc-2', 'completed');

    useAppStore.getState().setDocumentRegistry({ 'doc-1': doc1 });
    expect(Object.keys(useAppStore.getState().documentRegistry)).toEqual(['doc-1']);

    useAppStore.getState().updateDocumentStatus('doc-2', doc2);
    expect(useAppStore.getState().documentRegistry['doc-2']?.status).toBe('completed');

    useAppStore.getState().removeDocument('doc-1');
    expect(useAppStore.getState().documentRegistry['doc-1']).toBeUndefined();

    useAppStore.getState().clearDocumentRegistry();
    expect(useAppStore.getState().documentRegistry).toEqual({});
  });

  it('manages localProgressQueue actions', () => {
    useAppStore.getState().setLocalProgress('f1', {
      filename: 'a.pdf',
      progressPct: 10,
      status: 'uploading',
    });
    useAppStore.getState().updateLocalProgressPct('f1', 75);
    expect(useAppStore.getState().localProgressQueue['f1']?.progressPct).toBe(75);

    useAppStore.getState().updateLocalProgressPct('f2', 20);
    expect(useAppStore.getState().localProgressQueue['f2']).toEqual({
      filename: 'Unknown',
      progressPct: 20,
      status: 'uploading',
    });

    useAppStore.getState().clearLocalProgress('f1');
    expect(useAppStore.getState().localProgressQueue['f1']).toBeUndefined();

    useAppStore.getState().clearAllLocalProgress();
    expect(useAppStore.getState().localProgressQueue).toEqual({});
  });

  it('manages chatMessages actions', () => {
    const msg: ChatMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'Hello',
      createdAt: '2026-01-01T00:00:00Z',
    };
    useAppStore.getState().addChatMessage(msg);
    useAppStore.getState().updateChatMessage('m1', (prev) => ({
      ...prev,
      content: `${prev.content} world`,
    }));
    expect(useAppStore.getState().chatMessages[0]?.content).toBe('Hello world');

    useAppStore.getState().clearChatMessages();
    expect(useAppStore.getState().chatMessages).toEqual([]);
  });

  it('persists themeMode to localStorage and toggles sidebarCollapsed', () => {
    useAppStore.getState().setSidebarCollapsed(true);
    expect(useAppStore.getState().sidebarCollapsed).toBe(true);

    useAppStore.getState().setThemeMode('dark');
    expect(useAppStore.getState().themeMode).toBe('dark');
    expect(localStorage.getItem('theme-preference')).toBe('dark');
  });
});
