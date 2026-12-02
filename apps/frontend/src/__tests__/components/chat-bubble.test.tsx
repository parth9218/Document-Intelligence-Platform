import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ChatBubble } from '@/components/chat/chat-bubble';
import type { ChatMessage } from '@/types/api';

describe('ChatBubble', () => {
  it('renders user message content', () => {
    const msg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: 'What is the retention policy?',
      createdAt: '2026-01-01T12:00:00Z',
    };

    render(<ChatBubble message={msg} />);
    expect(screen.getByText('What is the retention policy?')).toBeInTheDocument();
  });

  it('renders assistant message with parsed inline citations and source accordion', () => {
    const msg: ChatMessage = {
      id: 'a1',
      role: 'assistant',
      content: 'Sessions expire after 24 hours [1].',
      citations: [{ index: 1, filename: 'policy.pdf', pageNumber: 3 }],
      contextChunks: [
        {
          documentId: 'd1',
          filename: 'policy.pdf',
          pageNumber: 3,
          content: 'Sessions expire after 24 hours.',
          similarityScore: 0.92,
        },
      ],
      isStreaming: false,
      createdAt: '2026-01-01T12:00:05Z',
    };

    render(<ChatBubble message={msg} />);
    expect(screen.getByText(/Sessions expire after 24 hours/)).toBeInTheDocument();
    expect(screen.getByText('[1]')).toBeInTheDocument();
  });

  it('renders error banner and empty-content fallback when not streaming', () => {
    const msg: ChatMessage = {
      id: 'a2',
      role: 'assistant',
      content: '',
      error: 'Stream interrupted',
      isStreaming: false,
      createdAt: '2026-01-01T12:00:10Z',
    };

    render(<ChatBubble message={msg} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Stream interrupted');
    expect(
      screen.getByText(/couldn't find any relevant information/i)
    ).toBeInTheDocument();
  });
});
