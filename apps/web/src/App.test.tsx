import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import i18n from './i18n.js';

const renderApp = (path = '/') =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe('App shell', () => {
  beforeEach(() => {
    void i18n.changeLanguage('th');
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ status: 'ok', db: 'skipped' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
      ),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders Thai by default and toggles to English', async () => {
    renderApp();
    expect(screen.getByText('บันทึกรูปหลักฐานการบรรจุตาม Lot No.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(await screen.findByText('Bagging evidence photos per Lot No.')).toBeInTheDocument();
  });

  it('validates the Lot No. live with the shared rule and normalises it', () => {
    renderApp();
    const input = screen.getByLabelText('Lot No.');
    const next = screen.getByRole('button', { name: 'ถัดไป' });

    fireEvent.change(input, { target: { value: 'ab' } });
    expect(screen.getByText(/รูปแบบ Lot No. ไม่ถูกต้อง/)).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(next).toBeDisabled();

    fireEvent.change(input, { target: { value: '  sb-2026-0001 ' } });
    expect(screen.getByText(/SB-2026-0001/)).toBeInTheDocument();
    expect(next).toBeEnabled();
  });

  it('shows API status from /health (network-only fetch)', async () => {
    renderApp();
    expect(await screen.findByText(/พร้อมใช้งาน/)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      '/api/v1/health',
      expect.objectContaining({ cache: 'no-store', credentials: 'omit' }),
    );
  });

  it('shows the offline banner and blocks Next when offline', () => {
    const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    renderApp();
    expect(screen.getByRole('alert')).toHaveTextContent('ออฟไลน์');
    fireEvent.change(screen.getByLabelText('Lot No.'), { target: { value: 'SB-2026-0001' } });
    expect(screen.getByRole('button', { name: 'ถัดไป' })).toBeDisabled();
    act(() => {
      spy.mockReturnValue(true);
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('lazy-loads non-operator routes', async () => {
    renderApp('/admin/areas');
    expect(await screen.findByText('หน้านี้จะพร้อมใน M4')).toBeInTheDocument();
  });
});
