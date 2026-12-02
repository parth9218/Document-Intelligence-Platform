import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { connectToProgressSSE } from '@/lib/sse-client';
import { apiRouting } from '@/config/api-routing';

type Listener = (event: MessageEvent) => void;

class MockEventSource {
  url: string;
  options: EventSourceInit | undefined;
  onopen: (() => void) | null = null;
  onerror: ((err: Event) => void) | null = null;
  listeners: Record<string, Listener[]> = {};
  close = vi.fn();

  constructor(url: string, options?: EventSourceInit) {
    this.url = url;
    this.options = options;
    MockEventSource.lastInstance = this;
  }

  addEventListener(type: string, listener: Listener) {
    if (!this.listeners[type]) {
      this.listeners[type] = [];
    }
    this.listeners[type].push(listener);
  }

  emit(type: string, data: string) {
    for (const listener of this.listeners[type] ?? []) {
      listener({ data } as MessageEvent);
    }
  }

  static lastInstance: MockEventSource | null = null;
}

describe('sse-client', () => {
  const originalRouting = { ...apiRouting };

  beforeEach(() => {
    MockEventSource.lastInstance = null;
    apiRouting.progress = 'mock';
    vi.stubGlobal('EventSource', MockEventSource);
  });

  afterEach(() => {
    Object.assign(apiRouting, originalRouting);
  });

  it('connects with withCredentials: true and dispatches snapshot, update, open, and error events', () => {
    const onSnapshot = vi.fn();
    const onUpdate = vi.fn();
    const onOpen = vi.fn();
    const onError = vi.fn();

    connectToProgressSSE({ onSnapshot, onUpdate, onOpen, onError });

    const instance = MockEventSource.lastInstance!;
    expect(instance.url).toBe('/api/documents/progress');
    expect(instance.options).toEqual({ withCredentials: true });

    instance.onopen?.();
    expect(onOpen).toHaveBeenCalledTimes(1);

    instance.emit('snapshot', JSON.stringify([{ documentId: 'd1', status: 'uploaded' }]));
    expect(onSnapshot).toHaveBeenCalledWith([{ documentId: 'd1', status: 'uploaded' }]);

    instance.emit('update', JSON.stringify({ documentId: 'd1', status: 'completed' }));
    expect(onUpdate).toHaveBeenCalledWith({ documentId: 'd1', status: 'completed' });

    const errEvent = new Event('error');
    instance.onerror?.(errEvent);
    expect(onError).toHaveBeenCalledWith(errEvent);
  });

  it('logs and ignores malformed JSON payloads without throwing', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onSnapshot = vi.fn();
    const onUpdate = vi.fn();

    connectToProgressSSE({ onSnapshot, onUpdate });

    const instance = MockEventSource.lastInstance!;
    instance.emit('snapshot', '{bad-json');
    instance.emit('update', '{bad-json');

    expect(onSnapshot).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(2);
    errorSpy.mockRestore();
  });
});
