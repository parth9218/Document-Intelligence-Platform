import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { UploadZone } from '@/components/upload/upload-zone';
import { ToastProvider } from '@/components/ui/toast';
import { useAppStore } from '@/store/useAppStore';
import type { DocumentStatusObject } from '@/types/api';

function makeActiveDoc(id: string): DocumentStatusObject {
  return {
    documentId: id,
    filename: `${id}.pdf`,
    mimeType: 'application/pdf',
    fileSizeBytes: 1024,
    status: 'extracting',
    progressPct: 30,
    processedChunks: 0,
    totalChunks: null,
    errorCode: null,
    errorMessage: null,
    createdAt: '2026-01-01T00:00:00Z',
  };
}

describe('UploadZone', () => {
  beforeEach(() => {
    useAppStore.setState({
      documentRegistry: {},
      localProgressQueue: {},
    });
  });

  it('invokes onFilesSelected for valid PDF and TXT files', () => {
    const onFilesSelected = vi.fn();
    const { container } = render(
      <ToastProvider>
        <UploadZone onFilesSelected={onFilesSelected} />
      </ToastProvider>
    );

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const validPdf = new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' });
    const validTxt = new File(['notes'], 'notes.txt', { type: 'text/plain' });

    fireEvent.change(input, { target: { files: [validPdf, validTxt] } });
    expect(onFilesSelected).toHaveBeenCalledTimes(1);
    expect(onFilesSelected).toHaveBeenCalledWith([validPdf, validTxt]);
  });

  it('rejects unsupported format, empty file, and oversized (>5MB) file via toast', () => {
    const onFilesSelected = vi.fn();
    const { container } = render(
      <ToastProvider>
        <UploadZone onFilesSelected={onFilesSelected} />
      </ToastProvider>
    );

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const badFile = new File(['img'], 'image.png', { type: 'image/png' });
    const emptyFile = new File([], 'empty.pdf', { type: 'application/pdf' });
    const bigFile = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'huge.pdf', {
      type: 'application/pdf',
    });

    fireEvent.change(input, { target: { files: [badFile, emptyFile, bigFile] } });

    expect(onFilesSelected).not.toHaveBeenCalled();
    expect(screen.getByText('Invalid File Format')).toBeInTheDocument();
    expect(screen.getByText('Empty File')).toBeInTheDocument();
    expect(screen.getByText('File Too Large')).toBeInTheDocument();
  });

  it('locks upload zone when 5 active uploads are in progress', () => {
    useAppStore.setState({
      documentRegistry: {
        d1: makeActiveDoc('d1'),
        d2: makeActiveDoc('d2'),
        d3: makeActiveDoc('d3'),
        d4: makeActiveDoc('d4'),
        d5: makeActiveDoc('d5'),
      },
    });

    const { container } = render(
      <ToastProvider>
        <UploadZone onFilesSelected={vi.fn()} />
      </ToastProvider>
    );

    expect(screen.getByText('Upload Queue Locked')).toBeInTheDocument();
    expect(screen.getByText('Concurrent Limit Reached')).toBeInTheDocument();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).toBeDisabled();
  });
});
