// Component-test harness: renders pages inside the REAL providers (Router,
// Toast, Auth) with a stubbed fetch. AuthProvider performs the genuine
// `/api/auth/me` round-trip against the stub, so tests exercise the true
// "auth state resolves before role-dependent rendering" path.
import { ReactElement } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import { AuthProvider } from '../auth';
import { ToastProvider } from '../components/Toast';
import type { MessageDTO, NotificationDTO, TaskCardDTO, TaskDetailDTO, UserDTO } from '../types';

/* ---------- fixture factories ---------- */

export const techDept = { id: 'd-tech', name: 'Technical', slug: 'technical' };
export const designDept = { id: 'd-design', name: 'Design', slug: 'design' };

export const leadUser: UserDTO = {
  id: 'u-lead', name: 'Lata Lead', email: 'lead@test.dev', role: 'LEAD', department: techDept,
};
export const coleadUser: UserDTO = {
  id: 'u-colead', name: 'Cyrus Colead', email: 'colead@test.dev', role: 'CO_LEAD', department: techDept,
};
export const memberUser: UserDTO = {
  id: 'u-member', name: 'Meera Member', email: 'member@test.dev', role: 'CORE_MEMBER', department: techDept,
};
export const designLeadUser: UserDTO = {
  id: 'u-designlead', name: 'Dhara Lead', email: 'designlead@test.dev', role: 'LEAD', department: designDept,
};
export const designMemberUser: UserDTO = {
  id: 'u-designmember', name: 'Deepa Member', email: 'designmember@test.dev', role: 'CORE_MEMBER', department: designDept,
};

const ISO = '2026-01-01T10:00:00.000Z';

export function taskCard(over: Partial<TaskCardDTO> = {}): TaskCardDTO {
  return {
    id: 't-1',
    title: 'Fix the footer',
    status: 'ASSIGNED',
    department: techDept,
    createdById: 'u-lead',
    creatorName: 'Lata Lead',
    deadline: null,
    tags: [],
    assignees: [],
    coordinatorName: null,
    assignmentCount: 1,
    submittedCount: 0,
    acceptedSubtasks: 0,
    totalSubtasks: 0,
    projectId: null,
    projectName: null,
    createdAt: ISO,
    updatedAt: ISO,
    ...over,
  };
}

/** Full task-detail fixture (TaskDetailDTO) built on the card defaults. */
export function taskDetail(over: Partial<TaskDetailDTO> = {}): TaskDetailDTO {
  return {
    ...taskCard(),
    description: 'Fix the broken footer links before launch.',
    assignments: [],
    subtasks: [],
    project: null,
    myAssignment: null,
    coordinatorId: null,
    isCoordinator: false,
    isCreator: true,
    ...over,
  };
}

/** Discussion-message fixture (server DTO shape, docs/CONTRACT.md). */
export function message(over: Partial<MessageDTO> = {}): MessageDTO {
  return {
    id: 'm-1',
    taskId: 't-1',
    author: { id: 'u-lead', name: 'Lata Lead' },
    body: 'Hello there',
    parentId: null,
    createdAt: ISO,
    ...over,
  };
}

/** Notification fixture — the bare DTO the server emits on 'notification:new'. */
export function notification(over: Partial<NotificationDTO> = {}): NotificationDTO {
  return {
    id: 'n-1',
    type: 'TASK_ASSIGNED',
    title: 'You were assigned a task',
    body: 'Fix the footer',
    taskId: 't-1',
    announcementId: null,
    read: false,
    createdAt: ISO,
    ...over,
  };
}

/* ---------- fetch stub ---------- */

export interface FetchCall { method: string; url: string; body?: string }

type Payload = unknown; // route handler result (serialized as JSON), or a function returning it

/**
 * Stubs global fetch with a route table keyed `"<METHOD> <path>"`.
 * Handlers may be values (=> 200 with that JSON body) or functions (invoked
 * per call — use for sequences or deferred promises). A missing body means 204.
 * To simulate a failure response, use a handler value carrying `__status`
 * (e.g. `{ __status: 403, error: 'forbidden' }` — api.ts surfaces `error`).
 * Returns the call log for request assertions.
 */
export function stubFetch(routes: Record<string, Payload>) {
  const calls: FetchCall[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const url = String(input);
    calls.push({ method, url, body: init?.body as string | undefined });
    const handler = routes[`${method} ${url}`];
    const payload = typeof handler === 'function' ? (handler as () => unknown)() : handler;
    const explicit = (payload && typeof payload === 'object' && '__status' in (payload as Record<string, unknown>))
      ? payload as { __status: number }
      : null;
    const status = explicit ? explicit.__status : (payload === undefined || payload === null ? 204 : 200);
    const json = async () => (payload === undefined || payload === null ? null : payload);
    return {
      ok: status < 400,
      status,
      json,
    } as unknown as Response;
  });
  vi.stubGlobal('fetch', fn);
  return { calls, fetchMock: fn };
}

/** Builds the standard route table for a logged-in session. */
export function apiRoutes(user: UserDTO | null, extra: Record<string, Payload> = {}) {
  return {
    'GET /api/auth/me': { user },
    'GET /api/departments': { departments: [techDept, designDept] },
    'GET /api/tags': { tags: [] },
    ...extra,
  };
}

/* ---------- render helper ---------- */

export function renderPage(ui: ReactElement, initialEntries: string[] = ['/tasks']) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <ToastProvider>
        <AuthProvider>{ui}</AuthProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
}

/** Renders a real <Routes> tree so navigation genuinely unmounts pages. */
export function renderRouted(routes: ReactElement, initialEntries: string[]) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <ToastProvider>
        <AuthProvider>{routes}</AuthProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
}
