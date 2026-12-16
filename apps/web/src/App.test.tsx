import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { AuthProvider } from './auth/AuthProvider.js';
import { LocalAuthClient } from './auth/local-auth-client.js';
import i18n from './i18n.js';
import { installFakeApi, ME, urlOf } from './test/fake-api.js';

const LOT_LABEL = 'หรือพิมพ์ Lot No. เอง (สำรอง)';

const renderApp = (path = '/') =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AuthProvider clients={[new LocalAuthClient()]}>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );

const signInVia = async (username: string, password: string) => {
  fireEvent.change(await screen.findByLabelText('ชื่อผู้ใช้'), { target: { value: username } });
  fireEvent.change(screen.getByLabelText('รหัสผ่าน'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'เข้าสู่ระบบ' }));
};

beforeEach(() => {
  void i18n.changeLanguage('th');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('App shell (signed in via restored session)', () => {
  beforeEach(() => {
    installFakeApi({ session: true });
  });

  it('renders Thai by default, shows the user, and toggles to English', async () => {
    renderApp();
    expect(await screen.findByText('บันทึกรูปประกอบ Lot')).toBeInTheDocument();
    expect(screen.getByText(ME.displayName)).toBeInTheDocument();
    const account = screen.getByRole('button', { name: `บัญชีของฉัน: ${ME.displayName}` });
    expect(account).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(account);
    expect(account).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Operator', { selector: '.role-badge' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(await screen.findByText('Record Lot photos')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('closes the account panel with Escape and returns focus to the button', async () => {
    renderApp();
    const account = await screen.findByRole('button', { name: /^บัญชีของฉัน/ });
    fireEvent.click(account);
    expect(screen.getByRole('region', { name: 'บัญชีของฉัน' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'บัญชีของฉัน' })).not.toBeInTheDocument();
    expect(account).toHaveFocus();
  });

  it('validates the Lot No. live with the shared rule and normalises it', async () => {
    renderApp();
    const input = await screen.findByLabelText(LOT_LABEL);
    const next = screen.getByRole('button', { name: 'ไป' });

    fireEvent.change(input, { target: { value: 'ab' } });
    expect(screen.getByText(/รูปแบบ Lot No. ไม่ถูกต้อง/)).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(next).toBeDisabled();

    fireEvent.change(input, { target: { value: '  sb-2026-0001 ' } });
    expect(screen.getByText(/SB-2026-0001/)).toBeInTheDocument();
    expect(next).toBeEnabled();
  });

  it('shows API status from /health (network-only, no token sent)', async () => {
    const { fetchMock } = installFakeApi({ session: true });
    renderApp();
    expect(await screen.findByText(/พร้อมใช้งาน/)).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([u]) => urlOf(u).endsWith('/health'));
    expect(call?.[1]).toMatchObject({ cache: 'no-store', credentials: 'omit' });
    expect(new Headers(call?.[1]?.headers).get('Authorization')).toBeNull();
  });

  it('shows the offline banner and blocks Next when offline', async () => {
    renderApp();
    await screen.findByLabelText(LOT_LABEL);
    const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('ออฟไลน์');
    fireEvent.change(screen.getByLabelText(LOT_LABEL), { target: { value: 'SB-2026-0001' } });
    expect(screen.getByRole('button', { name: 'ไป' })).toBeDisabled();
    act(() => {
      spy.mockReturnValue(true);
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('hides role-gated pages from users without the role (API enforces it too)', async () => {
    renderApp('/admin/areas');
    expect(await screen.findByText('คุณไม่มีสิทธิ์ใช้หน้านี้')).toBeInTheDocument();
  });

  it('lazy-loads pages the user may open', async () => {
    renderApp('/somewhere');
    expect(await screen.findByText('หน้านี้จะพร้อมเร็ว ๆ นี้')).toBeInTheDocument();
  });
});

describe('local sign-in', () => {
  it('sends signed-out users to the login page, rejects a wrong password, then signs in', async () => {
    const { state } = installFakeApi();
    renderApp('/');
    await signInVia('SB.Operator', 'wrong');
    expect(await screen.findByText('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง')).toBeInTheDocument();
    expect(screen.getByLabelText('รหัสผ่าน')).toHaveValue('');

    await signInVia('SB.Operator', state.password);
    expect(await screen.findByLabelText(LOT_LABEL)).toBeInTheDocument();
    expect(screen.getByText(ME.displayName)).toBeInTheDocument();
  });

  it('sends the CSRF header and includes cookies only on auth calls', async () => {
    const { fetchMock, state } = installFakeApi();
    renderApp('/login');
    await signInVia('sb.operator', state.password);
    await screen.findByLabelText(LOT_LABEL);
    const login = fetchMock.mock.calls.find(([u]) => urlOf(u).endsWith('/auth/login'));
    expect(new Headers(login?.[1]?.headers).get('x-bagcheck-csrf')).toBe('1');
    expect(login?.[1]?.credentials).toBe('include');
    const me = fetchMock.mock.calls.find(([u]) => urlOf(u).endsWith('/me'));
    expect(me?.[1]?.credentials).toBe('omit');
    expect(new Headers(me?.[1]?.headers).get('Authorization')).toBe('Bearer tok-1');
  });

  it('forces a temporary password to be changed before anything else', async () => {
    const { state } = installFakeApi({ mustChangePassword: true });
    renderApp('/');
    await signInVia('sb.operator', state.password);
    expect(await screen.findByText('กรุณาตั้งรหัสผ่านใหม่ก่อนเริ่มใช้งาน')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('รหัสผ่านปัจจุบัน'), { target: { value: state.password } });
    fireEvent.change(screen.getByLabelText('รหัสผ่านใหม่'), { target: { value: 'short' } });
    fireEvent.change(screen.getByLabelText('ยืนยันรหัสผ่านใหม่'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(await screen.findByText(/ต้องมีอย่างน้อย 10 ตัวอักษร/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('รหัสผ่านใหม่'), {
      target: { value: 'a long new passphrase' },
    });
    fireEvent.change(screen.getByLabelText('ยืนยันรหัสผ่านใหม่'), {
      target: { value: 'different one!!' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(await screen.findByText('รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('ยืนยันรหัสผ่านใหม่'), {
      target: { value: 'a long new passphrase' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(await screen.findByLabelText(LOT_LABEL)).toBeInTheDocument();
    expect(state.password).toBe('a long new passphrase');
  });

  it('signs out back to the login page and ends the server session', async () => {
    const { state } = installFakeApi({ session: true });
    renderApp('/');
    fireEvent.click(await screen.findByRole('button', { name: /^บัญชีของฉัน/ }));
    fireEvent.click(screen.getByRole('button', { name: 'ออกจากระบบ' }));
    expect(await screen.findByLabelText('ชื่อผู้ใช้')).toBeInTheDocument();
    expect(state.session).toBe(false);
    expect(state.calls).toContain('POST /auth/logout');
  });
});
