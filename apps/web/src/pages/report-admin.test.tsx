import type {
  AdminArea,
  AreaAssignment,
  AuditEntry,
  MeResponse,
  VersionHistoryResponse,
} from '@bagcheck/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { App } from '../App.js';
import { AuthProvider } from '../auth/AuthProvider.js';
import { LocalAuthClient } from '../auth/local-auth-client.js';
import i18n from '../i18n.js';
import { installFakeApi, ME, urlOf } from '../test/fake-api.js';
import { auditValue, toUpdate, valuesOf } from './admin/area-form.js';

const renderApp = (path: string) =>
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

const json = (status: number, body: unknown, problem = false) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': problem ? 'application/problem+json' : 'application/json' },
  });
const problem = (status: number, code: string) => json(status, { code, status }, true);

/** Adds routes to the fake API; anything else falls through to it. */
const extendApi = (
  me: MeResponse,
  route: (method: string, path: string, body: Record<string, unknown>) => Response | undefined,
) => {
  const { state, fetchMock: base } = installFakeApi({ session: true, me });
  const calls: string[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const path = urlOf(input).replace(/^.*\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${path}`);
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const res = route(method, path, body);
    return res ? Promise.resolve(res) : base(input, init);
  });
  return { state, calls };
};

const SUPERVISOR: MeResponse = {
  ...ME,
  displayName: 'Sup K',
  roles: ['Supervisor'],
  areas: [{ id: 'a1', code: 'SB', nameTh: 'ถุงเล็ก', nameEn: 'Small bag', role: 'supervisor' }],
};
const LOT = 'SB-2026-0001';
const HISTORY: VersionHistoryResponse = {
  lotNo: LOT,
  area: { id: 'a1', code: 'SB' },
  currentVersionNo: 2,
  versions: [
    {
      versionNo: 2,
      createdAt: '2026-12-04T03:00:00.000Z',
      createdBy: { id: 'u1', displayName: 'Operator A' },
      photoCount: 2,
      added: 1,
      removed: 1,
      reason: 'retake, blurry',
    },
    {
      versionNo: 1,
      createdAt: '2026-12-03T03:00:00.000Z',
      createdBy: { id: 'u1', displayName: 'Operator A' },
      photoCount: 2,
      added: 2,
      removed: 0,
      reason: null,
    },
  ],
};
const versionOf = (n: number, ids: string[]) => ({
  lotNo: LOT,
  area: HISTORY.area,
  currentVersionNo: 2,
  urlsExpireAt: new Date(Date.now() + 600_000).toISOString(),
  version: {
    versionNo: n,
    createdAt: '2026-12-04T03:00:00.000Z',
    createdBy: { id: 'u1', displayName: 'Operator A' },
    reason: null,
    areaRulesVersion: 1,
    photos: ids.map((photoId, i) => ({
      photoId,
      position: i,
      contentType: 'image/jpeg' as const,
      width: 1600,
      height: 1200,
      takenAt: null,
      url: `https://s3.test/photos/${photoId}.jpg?sig=get`,
    })),
  },
});

// jsdom cannot navigate: the zip link's automatic click is only recorded.
let linkClick: Mock<() => void>;
beforeEach(() => {
  void i18n.changeLanguage('th');
  localStorage.clear();
  linkClick = vi.fn<() => void>();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(linkClick);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('report by Lot (M5, prototype "Supervisor board")', () => {
  it('finds a Lot, shows the current photos and history, picks v1 and downloads its zip', async () => {
    const { calls } = extendApi(SUPERVISOR, (method, path, body) => {
      if (path === `/records/${LOT}/versions`) return json(200, HISTORY);
      if (path === `/records/${LOT}/versions/2`) return json(200, versionOf(2, ['p2', 'p3']));
      if (path === `/records/${LOT}/versions/1`) return json(200, versionOf(1, ['p1', 'p2']));
      if (method === 'POST' && path === `/records/${LOT}/export`) {
        return json(200, {
          url: 'https://s3.test/exports/x.zip?sig=get',
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          fileName: `${LOT}_v${String(body.versionNo)}.zip`,
          versionNo: body.versionNo,
          photoCount: 2,
        });
      }
      return undefined;
    });
    renderApp('/');
    fireEvent.click(await screen.findByRole('link', { name: 'ไปหน้า Report หัวหน้างาน' }));
    expect(await screen.findByText('Area ที่คุณดูได้: SB')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('ค้นหาด้วย Lot No.'), {
      target: { value: ' sb-2026-0001 ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'ค้นหา' }));

    expect(await screen.findByText(`Lot ${LOT}`)).toBeInTheDocument();
    expect(screen.getByText('ปัจจุบัน v2')).toBeInTheDocument();
    expect(screen.getByText('2 เวอร์ชัน')).toBeInTheDocument();
    expect(await screen.findByText('รูปของ v2 (ปัจจุบัน)')).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'รูป 1' })).toHaveAttribute(
      'src',
      'https://s3.test/photos/p2.jpg?sig=get',
    );
    const history = screen.getByRole('list', { name: 'Revision history' });
    expect(within(history).getByText(/\+1 \/ −1 รูป/)).toBeInTheDocument();
    expect(within(history).getByText('เหตุผล: retake, blurry')).toBeInTheDocument();
    expect(within(history).getByText(/สร้างใหม่/)).toBeInTheDocument();

    fireEvent.click(within(history).getAllByRole('button')[1]!);
    expect(await screen.findByText('รูปของ v1 (เวอร์ชันก่อนหน้า)')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('img', { name: 'รูป 1' })).toHaveAttribute(
        'src',
        'https://s3.test/photos/p1.jpg?sig=get',
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'ดาวน์โหลด zip (v1)' }));
    const link = await screen.findByRole('link', { name: /SB-2026-0001_v1\.zip/ });
    expect(link).toHaveAttribute('href', 'https://s3.test/exports/x.zip?sig=get');
    expect(link).toHaveAttribute('download', 'SB-2026-0001_v1.zip');
    expect(linkClick).toHaveBeenCalled();
    expect(calls).toContain(`POST /records/${LOT}/export`);
  });

  it('opens a photo full screen and pages through it', async () => {
    extendApi(SUPERVISOR, (_m, path) => {
      if (path === `/records/${LOT}/versions`) return json(200, HISTORY);
      if (path === `/records/${LOT}/versions/2`) return json(200, versionOf(2, ['p2', 'p3']));
      return undefined;
    });
    renderApp(`/report/${LOT}`);
    fireEvent.click(await screen.findByRole('button', { name: 'ดูรูป 1 เต็มจอ' }));
    const viewer = screen.getByRole('dialog');
    expect(within(viewer).getByText('1 / 2')).toBeInTheDocument();
    expect(within(viewer).getByRole('button', { name: 'ก่อนหน้า' })).toBeDisabled();
    fireEvent.click(within(viewer).getByRole('button', { name: 'ถัดไป' }));
    expect(within(viewer).getByText('2 / 2')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(within(viewer).getByText('1 / 2')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the orange notice for a Lot outside my Areas, and not-found for an unknown Lot', async () => {
    extendApi(SUPERVISOR, (_m, path) => {
      if (path === '/records/GR-2026-0001/versions') return problem(403, 'AREA_MISMATCH');
      if (path === '/records/SB-2026-9999/versions') return problem(404, 'LOT_NOT_FOUND');
      return undefined;
    });
    const first = renderApp('/report/GR-2026-0001');
    expect(await screen.findByText('Lot GR-2026-0001 อยู่นอก Area ที่คุณดูแล')).toBeInTheDocument();
    first.unmount();
    renderApp('/report/SB-2026-9999');
    expect(await screen.findByText('ไม่พบ Lot SB-2026-9999')).toBeInTheDocument();
  });

  it('keeps Operators out of the report', async () => {
    installFakeApi({ session: true });
    renderApp(`/report/${LOT}`);
    await waitFor(() => {
      expect(screen.queryByText('Report ตาม Lot')).not.toBeInTheDocument();
    });
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
  });
});

const ADMIN: MeResponse = {
  ...ME,
  displayName: 'Admin',
  roles: ['AreaAdmin'],
  areas: [{ id: 'a1', code: 'SB', nameTh: 'ถุงเล็ก', nameEn: 'Small bag', role: 'area_admin' }],
};
const t0 = '2026-12-01T00:00:00.000Z';
const usedArea: AdminArea = {
  id: 'a1',
  code: 'SB',
  nameTh: 'ถุงเล็ก',
  nameEn: 'Small bag',
  status: 'active',
  minPhotos: 2,
  maxPhotos: 4,
  reasonRequiredOnUpdate: true,
  rulesVersion: 1,
  lotCount: 3,
  createdAt: t0,
  updatedAt: t0,
};

describe('Area admin (M5, prototype "Admin")', () => {
  it('locks the code of a used Area, edits its rules and creates a new Area', async () => {
    const areas: AdminArea[] = [{ ...usedArea }];
    const sent: { method: string; path: string; body: Record<string, unknown> }[] = [];
    extendApi(ADMIN, (method, path, body) => {
      if (!path.startsWith('/admin/')) return undefined;
      sent.push({ method, path, body });
      if (method === 'GET' && path === '/admin/areas') return json(200, { areas });
      if (method === 'PATCH' && path === '/admin/areas/a1') {
        Object.assign(areas[0]!, body);
        return json(200, areas[0]);
      }
      if (method === 'POST' && path === '/admin/areas') {
        if (body.code === 'SB') return problem(409, 'AREA_CODE_TAKEN');
        const created = { ...usedArea, ...body, id: 'a9', lotCount: 0 };
        areas.push(created);
        return json(201, created);
      }
      return undefined;
    });
    renderApp('/');
    fireEvent.click(await screen.findByRole('link', { name: 'ไปหน้าจัดการ Area' }));
    expect(await screen.findByText('1 Area')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'แก้ไข SB' }));
    const form = screen.getByRole('form', { name: 'แก้ไข Area SB' });
    expect(within(form).getByLabelText('รหัส')).toBeDisabled();
    expect(within(form).getByText(/แก้รหัสไม่ได้: มี 3 Lot/)).toBeInTheDocument();
    expect(within(form).getByRole('button', { name: 'ลบ' })).toBeDisabled();
    fireEvent.change(within(form).getByLabelText('รูปสูงสุดต่อ Lot'), { target: { value: '6' } });
    fireEvent.click(within(form).getByRole('button', { name: 'บันทึก' }));
    expect(await screen.findByText('บันทึกแล้ว')).toBeInTheDocument();
    // Only what changed is sent, so the audit shows exactly that.
    expect(sent.find((s) => s.method === 'PATCH')?.body).toEqual({ maxPhotos: 6 });

    fireEvent.click(screen.getByRole('button', { name: '+ เพิ่ม Area' }));
    const create = screen.getByRole('form', { name: 'Area ใหม่' });
    fireEvent.click(within(create).getByRole('button', { name: 'บันทึก' }));
    expect(within(create).getByText('กรุณาใส่ชื่อภาษาไทย')).toBeInTheDocument();
    expect(sent.some((s) => s.method === 'POST')).toBe(false);

    fireEvent.change(within(create).getByLabelText('รหัส'), { target: { value: 'sb' } });
    fireEvent.change(within(create).getByLabelText('ชื่อ (ไทย)'), { target: { value: 'ถุงใหญ่' } });
    fireEvent.change(within(create).getByLabelText('ชื่อ (อังกฤษ)'), {
      target: { value: 'Big bag' },
    });
    fireEvent.click(within(create).getByRole('button', { name: 'บันทึก' }));
    expect(await within(create).findByText('รหัสนี้มี Area อื่นใช้แล้ว')).toBeInTheDocument();

    fireEvent.change(within(create).getByLabelText('รหัส'), { target: { value: ' bb ' } });
    fireEvent.click(within(create).getByRole('button', { name: 'บันทึก' }));
    expect(await screen.findByText('2 Area')).toBeInTheDocument();
    expect(sent.filter((s) => s.method === 'POST').at(-1)?.body).toMatchObject({
      code: 'BB',
      nameTh: 'ถุงใหญ่',
      minPhotos: 1,
      maxPhotos: 8,
    });
  });

  it('deletes an unused Area after confirming', async () => {
    const areas: AdminArea[] = [{ ...usedArea, lotCount: 0 }];
    extendApi(ADMIN, (method, path) => {
      if (method === 'GET' && path === '/admin/areas') return json(200, { areas });
      if (method === 'DELETE' && path === '/admin/areas/a1') {
        areas.pop();
        return new Response(null, { status: 204 });
      }
      return undefined;
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    renderApp('/admin');
    fireEvent.click(await screen.findByRole('button', { name: 'แก้ไข SB' }));
    const del = screen.getByRole('button', { name: 'ลบ' });
    fireEvent.click(del);
    expect(screen.getByText('1 Area')).toBeInTheDocument();
    fireEvent.click(del);
    expect(await screen.findByText('คุณยังไม่ได้ดูแล Area ใด')).toBeInTheDocument();
    expect(confirm).toHaveBeenCalledWith('ลบ Area SB? ลบแล้วกู้คืนไม่ได้');
  });

  it('assigns and removes users, but never offers removing an Area admin', async () => {
    let assignments: AreaAssignment[] = [
      { userId: 'u0', displayName: 'Admin', username: 'admin', role: 'area_admin', assignedAt: t0 },
    ];
    extendApi(ADMIN, (method, path, body) => {
      if (method === 'GET' && path === '/admin/areas') return json(200, { areas: [usedArea] });
      if (method === 'GET' && path === '/admin/users') {
        return json(200, {
          users: [
            { id: 'u2', displayName: 'Operator B', username: 'op.b', isActive: true, appRoles: [] },
            { id: 'u3', displayName: 'Gone', username: null, isActive: false, appRoles: [] },
          ],
        });
      }
      if (path === '/admin/areas/a1/users' && method === 'GET') {
        return json(200, { areaId: 'a1', assignments });
      }
      if (path === '/admin/areas/a1/users' && method === 'PUT') {
        assignments = [
          ...assignments,
          {
            userId: String(body.userId),
            displayName: 'Operator B',
            username: 'op.b',
            role: body.role as 'operator',
            assignedAt: t0,
          },
        ];
        return json(200, { areaId: 'a1', assignments });
      }
      if (method === 'DELETE' && path === '/admin/areas/a1/users?userId=u2&role=supervisor') {
        assignments = assignments.filter((a) => a.userId !== 'u2');
        return new Response(null, { status: 204 });
      }
      return undefined;
    });
    renderApp('/admin/areas/a1/users');
    expect(await screen.findByText('ผู้ใช้ใน Area SB')).toBeInTheDocument();
    expect(await screen.findByText('Area admin')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^นำออก/ })).not.toBeInTheDocument();

    const picker = screen.getByLabelText('เลือกผู้ใช้');
    await waitFor(() => {
      expect(within(picker).getByRole('option', { name: 'Operator B (op.b)' })).toBeInTheDocument();
    });
    expect(within(picker).queryByRole('option', { name: 'Gone' })).not.toBeInTheDocument();
    fireEvent.change(picker, { target: { value: 'u2' } });
    fireEvent.change(screen.getByLabelText('สิทธิ์'), { target: { value: 'supervisor' } });
    fireEvent.click(screen.getByRole('button', { name: 'ให้สิทธิ์' }));
    const remove = await screen.findByRole('button', { name: 'นำออก Operator B Supervisor' });
    fireEvent.click(remove);
    await waitFor(() => {
      expect(screen.queryByText('Operator B')).not.toBeInTheDocument();
    });
  });

  it('shows the audit log with old → new values and names whose role changed', async () => {
    const entries: AuditEntry[] = [
      {
        id: 'e2',
        at: t0,
        actor: { id: 'u0', displayName: 'Admin' },
        entity: 'user_area',
        entityId: 'a1',
        action: 'insert',
        subject: { id: 'u2', displayName: 'Operator B' },
        changes: [{ field: 'role', before: null, after: 'operator' }],
      },
      {
        id: 'e1',
        at: t0,
        actor: null,
        entity: 'area',
        entityId: 'a1',
        action: 'update',
        subject: null,
        changes: [{ field: 'max_photos', before: 4, after: 6 }],
      },
    ];
    extendApi(ADMIN, (method, path) => {
      if (method === 'GET' && path === '/admin/areas') return json(200, { areas: [usedArea] });
      if (path === '/admin/audit?id=a1') return json(200, { entries });
      return undefined;
    });
    renderApp('/admin/areas/a1/audit');
    expect(await screen.findByText('Audit log · Area SB')).toBeInTheDocument();
    expect(await screen.findByText(/สิทธิ์ของ Operator B · เพิ่ม/)).toBeInTheDocument();
    expect(screen.getByText(/Area · แก้ไข/)).toBeInTheDocument();
    const maxRow = screen.getByText(/รูปสูงสุด:/).closest('li');
    expect(maxRow).toHaveTextContent('รูปสูงสุด: 4 → 6');
    expect(screen.getByText(/ · ระบบ$/)).toBeInTheDocument();
  });

  it('refuses the per-Area screens for an Area I do not administer', async () => {
    extendApi(ADMIN, (method, path) =>
      method === 'GET' && path === '/admin/areas' ? json(200, { areas: [usedArea] }) : undefined,
    );
    renderApp('/admin/areas/zz/users');
    expect(await screen.findByText('คุณไม่ได้ดูแล Area นี้')).toBeInTheDocument();
  });
});

describe('area form helpers', () => {
  it('sends only the fields that changed, status included', () => {
    const v = { ...valuesOf(usedArea), nameEn: ' Small bag ', maxPhotos: '6', active: false };
    expect(toUpdate(usedArea, v)).toEqual({ maxPhotos: 6, status: 'retired' });
    expect(toUpdate(usedArea, valuesOf(usedArea))).toEqual({});
  });

  it('shows audit values plainly', () => {
    expect(auditValue(null)).toBe('—');
    expect(auditValue(undefined)).toBe('—');
    expect(auditValue('x')).toBe('x');
    expect(auditValue(true)).toBe('true');
    expect(auditValue(3)).toBe('3');
    expect(auditValue({ a: 1 })).toBe('{"a":1}');
  });
});
