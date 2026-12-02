import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useUpload } from '@/hooks/useUpload';
import { useAppStore } from '@/store/useAppStore';
import { ToastProvider } from '@/components/ui/toast';
import * as apiClientModule from '@/lib/api-client';
import * as s3UploaderModule from '@/lib/s3-uploader';

const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(ToastProvider, null, children);

describe('useUpload hook', () => {
  beforeEach(() => {
    useAppStore.setState({
      documentRegistry: {},
      localProgressQueue: {},
    });
    vi.restoreAllMocks();
  });

  it('handles mixed ready and rejected files, uploads to S3, and confirms upload', async () => {
    const validFile = new File(['%PDF-1.4'], 'valid.pdf', { type: 'application/pdf' });
    const badFile = new File(['x'], 'bad.exe', { type: 'application/octet-stream' });

    const apiSpy = vi
      .spyOn(apiClientModule, 'apiClient')
      .mockResolvedValueOnce({
        results: [
          {
            filename: 'valid.pdf',
            status: 'ready',
            documentId: 'doc-1',
            uploadUrl: 'https://s3.example.com/upload',
            uploadFields: { key: 'uploads/doc-1.pdf' },
            s3Key: 'uploads/doc-1.pdf',
          },
          {
            filename: 'bad.exe',
            status: 'rejected',
            error: 'invalid_mime_type',
            message: 'Unsupported file type',
          },
        ],
      })
      .mockResolvedValueOnce({ documentId: 'doc-1', status: 'uploaded' });

    const s3Spy = vi
      .spyOn(s3UploaderModule, 'uploadToS3')
      .mockImplementation(async ({ onProgress }) => {
        onProgress?.(100);
      });

    const { result } = renderHook(() => useUpload(), { wrapper });

    await act(async () => {
      await result.current.uploadFiles([validFile, badFile]);
    });

    expect(s3Spy).toHaveBeenCalledTimes(1);
    expect(apiSpy).toHaveBeenCalledWith('documents', '/api/documents/doc-1/confirm-upload', {
      method: 'POST',
    });

    const state = useAppStore.getState();
    expect(state.localProgressQueue['doc-1']).toBeUndefined();
    const rejectedEntry = Object.values(state.documentRegistry).find(
      (doc) => doc.filename === 'bad.exe'
    );
    expect(rejectedEntry?.status).toBe('failed');
    expect(rejectedEntry?.errorCode).toBe('invalid_mime_type');
  });

  it('marks document failed in registry if S3 upload rejects', async () => {
    const validFile = new File(['%PDF-1.4'], 'fail.pdf', { type: 'application/pdf' });

    vi.spyOn(apiClientModule, 'apiClient').mockResolvedValueOnce({
      results: [
        {
          filename: 'fail.pdf',
          status: 'ready',
          documentId: 'doc-fail',
          uploadUrl: 'https://s3.example.com/upload',
          uploadFields: { key: 'uploads/doc-fail.pdf' },
          s3Key: 'uploads/doc-fail.pdf',
        },
      ],
    });

    vi.spyOn(s3UploaderModule, 'uploadToS3').mockRejectedValueOnce(
      new Error('S3 upload returned status 403')
    );

    const { result } = renderHook(() => useUpload(), { wrapper });

    await act(async () => {
      await result.current.uploadFiles([validFile]);
    });

    const state = useAppStore.getState();
    expect(state.documentRegistry['doc-fail']?.status).toBe('failed');
    expect(state.documentRegistry['doc-fail']?.errorCode).toBe('upload_failure');
  });
});
