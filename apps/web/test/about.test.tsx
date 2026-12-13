// @vitest-environment jsdom
// Settings → About links the third-party licences the build writes (pre-beta review, 2026-12-10).

import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AboutSection } from '../src/components/AboutSection.tsx';
import { renderApp } from './render.tsx';

describe('About', () => {
  it('links the licences of the software RailTally includes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ version: '0.7.0' }), { headers: { 'content-type': 'application/json' } }),
      ),
    );
    renderApp(<AboutSection />);
    const link = await screen.findByRole('link', { name: 'their licences' });
    expect(link.getAttribute('href')).toBe('/third-party-notices.txt');
  });

  it('offers an email to RailTally with the questions and setup details, for people without GitHub', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ version: '0.8.1' }), { headers: { 'content-type': 'application/json' } }),
      ),
    );
    renderApp(<AboutSection />);
    await screen.findByText('RailTally version: 0.8.1', { exact: false });
    const href = screen.getByRole('link', { name: 'Email info@railtally.com' }).getAttribute('href') ?? '';
    const url = new URL(href);
    expect(url.protocol).toBe('mailto:');
    expect(url.pathname).toBe('info@railtally.com');
    expect(url.searchParams.get('subject')).toBe('RailTally problem report');
    const body = url.searchParams.get('body') ?? '';
    expect(body).toContain('What happened?');
    expect(body).toContain('RailTally version: 0.8.1');
    expect(body).toContain('Runs as: Server');
  });
});
