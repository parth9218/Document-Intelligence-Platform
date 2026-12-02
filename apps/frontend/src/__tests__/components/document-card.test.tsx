import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DocumentCard } from '@/components/documents/document-card';
import { ToastProvider } from '@/components/ui/toast';
import { useAppStore } from '@/store/useAppStore';
import type { DocumentStatusObject } from '@/types/api';

const makeDoc = (overrides: Partial<DocumentStatusObject> = {}): DocumentStatusObject => ({
  documentId: 'doc-1',
  filename: 'architecture.pdf',
  mimeType: 'application/pdf',
  fileSizeBytes: 1048576,
  status: 'chunking',
  progressPct: 40,
  processedChunks: 4,
  totalChunks: 10,
  errorCode: null,
  errorMessage: null,
  createdAt: '2026-01-01T00:00:00Z',
  ...overrides,
});

describe('DocumentCard', () => {
  beforeEach(() => {
    useAppStore.setState({ documentRegistry: {} });
  });

  it('displays chunking progress sub-stage message', () => {
    render(
      <ToastProvider>
        <DocumentCard doc={makeDoc({ status: 'chunking', processedChunks: 4, totalChunks: 10 })} />
      </ToastProvider>
    );

    expect(screen.getByText('architecture.pdf')).toBeInTheDocument();
    expect(screen.getByText('Chunking')).toBeInTheDocument();
    expect(screen.getByText('Chunking (4 of 10 chunks)...')).toBeInTheDocument();
  });

  it('displays failed state error message and removes document on Dismiss', () => {
    const failedDoc = makeDoc({
      documentId: 'doc-err',
      status: 'failed',
      errorCode: 'corrupt_pdf',
      errorMessage: 'Corrupt PDF header',
    });
    useAppStore.setState({ documentRegistry: { 'doc-err': failedDoc } });

    render(
      <ToastProvider>
        <DocumentCard doc={failedDoc} />
      </ToastProvider>
    );

    expect(screen.getByText('Corrupt PDF header')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /dismiss/i }));
    expect(useAppStore.getState().documentRegistry['doc-err']).toBeUndefined();
  });
});
