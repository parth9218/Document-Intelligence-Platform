import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useQuery } from '@/hooks/useQuery';
import { useAppStore } from '@/store/useAppStore';
import { apiRouting } from '@/config/api-routing';

function createSseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe('useQuery hook', () => {
  beforeEach(() => {
    apiRouting.query = 'mock';
    useAppStore.setState({ chatMessages: [] });
    vi.restoreAllMocks();
  });

  it('streams context, tokens, citations, and done events into chatMessages', async () => {
    const sseData = [
      'event: context\ndata: {"results":[{"documentId":"d1","filename":"doc.pdf","pageNumber":2,"content":"Hello world","similarityScore":0.95}]}\n\n',
      'event: token\ndata: {"token":"The answer is "}\n\n',
      'event: token\ndata: {"token":"42 [1]."}\n\n',
      'event: citation\ndata: {"index":1,"filename":"doc.pdf","pageNumber":2}\n\n',
      'event: done\ndata: [DONE]\n\n',
    ];

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(createSseStream(sseData), {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    );

    const { result } = renderHook(() => useQuery());

    await act(async () => {
      await result.current.submitQuery('What is the answer?');
    });

    const messages = useAppStore.getState().chatMessages;
    expect(messages).toHaveLength(2);
    expect(messages[0]?.role).toBe('user');
    expect(messages[0]?.content).toBe('What is the answer?');

    const assistant = messages[1]!;
    expect(assistant.role).toBe('assistant');
    expect(assistant.content).toBe('The answer is 42 [1].');
    expect(assistant.citations).toEqual([{ index: 1, filename: 'doc.pdf', pageNumber: 2 }]);
    expect(assistant.contextChunks).toHaveLength(1);
    expect(assistant.isStreaming).toBe(false);
  });

  it('records error on assistant message when HTTP response is non-OK', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Query service unavailable' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const { result } = renderHook(() => useQuery());

    await act(async () => {
      await result.current.submitQuery('Test query');
    });

    const messages = useAppStore.getState().chatMessages;
    expect(result.current.error).toBe('Query service unavailable');
    expect(messages[1]?.error).toBe('Query service unavailable');
    expect(messages[1]?.isStreaming).toBe(false);
  });
});
