import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { DevToolbar } from '@/components/dev-toolbar';
import { Sidebar } from '@/components/layout/sidebar';
import SandboxPage from '@/app/sandbox/page';
import { ToastProvider } from '@/components/ui/toast';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
}));

vi.mock('next/image', () => ({
  default: (props: React.ImgHTMLAttributes<HTMLImageElement>) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img {...props} alt={props.alt || ''} />
  ),
}));

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

describe('environment gates across local, dev, stg, prod', () => {
  beforeEach(() => {
    delete window.__APP_CONFIG__;
  });

  afterEach(() => {
    delete window.__APP_CONFIG__;
  });

  it.each(['local', 'dev'] as const)('renders DevToolbar, Sidebar dev links, and SandboxPage in %s', async (env) => {
    window.__APP_CONFIG__ = { APP_ENV: env };

    const { container } = render(<DevToolbar />);
    await waitFor(() => {
      expect(container.querySelector('button[title="Developer Routing Controls"]')).toBeInTheDocument();
    });

    render(<Sidebar />);
    expect(screen.getByText('Sandbox UI')).toBeInTheDocument();
    expect(screen.getByText('Swagger API Docs')).toBeInTheDocument();

    render(
      <ToastProvider>
        <SandboxPage />
      </ToastProvider>
    );
    expect(screen.getByText('UI Component Sandbox')).toBeInTheDocument();
  });

  it.each(['stg', 'prod'] as const)('hides DevToolbar, Sidebar dev links, and returns 404 for SandboxPage in %s', async (env) => {
    window.__APP_CONFIG__ = { APP_ENV: env };

    const { container } = render(<DevToolbar />);
    await waitFor(() => {
      expect(container.firstChild).toBeNull();
    });

    render(<Sidebar />);
    expect(screen.queryByText('Sandbox UI')).not.toBeInTheDocument();
    expect(screen.queryByText('Swagger API Docs')).not.toBeInTheDocument();

    render(
      <ToastProvider>
        <SandboxPage />
      </ToastProvider>
    );
    expect(screen.getByText('404')).toBeInTheDocument();
    expect(screen.queryByText('UI Component Sandbox')).not.toBeInTheDocument();
  });
});
