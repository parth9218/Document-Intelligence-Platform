import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { uploadToS3 } from '@/lib/s3-uploader';

interface MockXHRInstance {
  open: ReturnType<typeof vi.fn>;
  send: ReturnType<typeof vi.fn>;
  upload: { onprogress: ((e: ProgressEvent) => void) | null };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  status: number;
  statusText: string;
}

describe('s3-uploader', () => {
  const OriginalXHR = globalThis.XMLHttpRequest;
  let lastXhr: MockXHRInstance;

  beforeEach(() => {
    const captureXhr = (instance: MockXHRInstance) => {
      lastXhr = instance;
    };

    class MockXHR implements MockXHRInstance {
      open = vi.fn();
      send = vi.fn();
      upload: { onprogress: ((e: ProgressEvent) => void) | null } = { onprogress: null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      status = 204;
      statusText = 'No Content';

      constructor() {
        captureXhr(this);
      }
    }

    globalThis.XMLHttpRequest = MockXHR as unknown as typeof XMLHttpRequest;
  });

  afterEach(() => {
    globalThis.XMLHttpRequest = OriginalXHR;
  });

  it('appends uploadFields in exact order and appends file last, then resolves on 204', async () => {
    const file = new File(['hello'], 'doc.pdf', { type: 'application/pdf' });
    const onProgress = vi.fn();

    const promise = uploadToS3({
      uploadUrl: 'https://s3.example.com/bucket',
      uploadFields: {
        key: 'uploads/doc.pdf',
        'Content-Type': 'application/pdf',
        Policy: 'base64policy',
      },
      file,
      onProgress,
    });

    expect(lastXhr.open).toHaveBeenCalledWith('POST', 'https://s3.example.com/bucket', true);
    const sentFormData = lastXhr.send.mock.calls[0][0] as FormData;
    const keys = Array.from(sentFormData.keys());
    expect(keys).toEqual(['key', 'Content-Type', 'Policy', 'file']);

    lastXhr.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 } as ProgressEvent);
    expect(onProgress).toHaveBeenCalledWith(50);

    lastXhr.status = 204;
    lastXhr.onload?.();
    await expect(promise).resolves.toBeUndefined();
  });

  it('rejects on non-2xx HTTP status', async () => {
    const file = new File(['hello'], 'doc.pdf', { type: 'application/pdf' });
    const promise = uploadToS3({
      uploadUrl: 'https://s3.example.com/bucket',
      uploadFields: { key: 'k' },
      file,
    });

    lastXhr.status = 403;
    lastXhr.statusText = 'Forbidden';
    lastXhr.onload?.();
    await expect(promise).rejects.toThrow(/403.*Forbidden/);
  });

  it('rejects on network error and abort', async () => {
    const file = new File(['hello'], 'doc.pdf', { type: 'application/pdf' });

    const p1 = uploadToS3({ uploadUrl: 'https://s3.example.com', uploadFields: {}, file });
    lastXhr.onerror?.();
    await expect(p1).rejects.toThrow(/Network error/);

    const p2 = uploadToS3({ uploadUrl: 'https://s3.example.com', uploadFields: {}, file });
    lastXhr.onabort?.();
    await expect(p2).rejects.toThrow(/aborted/);
  });
});
