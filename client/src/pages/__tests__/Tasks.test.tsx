// Role-dependent UI on the Tasks listing: New Task visibility for LEAD/CO_LEAD,
// absence for CORE_MEMBER and while authentication is still resolving, and the
// contextual Delete action (own-department tasks only, confirmation required,
// single request, success + failure toasts, list refresh).
import { describe, it, expect } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import Tasks from '../Tasks';
import {
  apiRoutes, renderPage, stubFetch, taskCard,
  leadUser, coleadUser, memberUser, designLeadUser, designDept,
} from '../../test/harness';

const techTask = taskCard(); // tech-department task created by the tech lead
const designTask = taskCard({
  id: 't-2', title: 'Design the poster', department: designDept, createdById: 'u-designlead', creatorName: 'Dhara Lead',
});

function taskRoutes(user: typeof leadUser | null) {
  return apiRoutes(user, { 'GET /api/tasks': { tasks: [techTask, designTask] } });
}

describe('Tasks page — New Task visibility', () => {
  it('shows the New Task action for a LEAD', async () => {
    stubFetch(taskRoutes(leadUser));
    renderPage(<Tasks />);
    expect(await screen.findByRole('button', { name: /new task/i })).toBeInTheDocument();
  });

  it('shows the New Task action for a CO_LEAD', async () => {
    stubFetch(taskRoutes(coleadUser));
    renderPage(<Tasks />);
    expect(await screen.findByRole('button', { name: /new task/i })).toBeInTheDocument();
  });

  it('never shows New Task for a CORE_MEMBER', async () => {
    stubFetch(taskRoutes(memberUser));
    renderPage(<Tasks />);
    await screen.findByText(techTask.title); // page fully loaded with a user
    expect(screen.queryByRole('button', { name: /new task/i })).not.toBeInTheDocument();
  });

  it('renders no role-dependent controls while authentication is still resolving', async () => {
    let resolveMe: (v: { user: typeof leadUser }) => void = () => undefined;
    const deferred = new Promise<{ user: typeof leadUser }>((res) => { resolveMe = res; });
    stubFetch({ ...taskRoutes(leadUser), 'GET /api/auth/me': () => deferred });
    renderPage(<Tasks />);
    // auth pending → no button yet; the gate renders nothing role-dependent
    expect(screen.queryByRole('button', { name: /new task/i })).not.toBeInTheDocument();
    resolveMe({ user: leadUser });
    expect(await screen.findByRole('button', { name: /new task/i })).toBeInTheDocument();
  });

  it('renders task rows from the API for every viewer', async () => {
    stubFetch(taskRoutes(memberUser));
    renderPage(<Tasks />);
    expect(await screen.findByText(techTask.title)).toBeInTheDocument();
    expect(await screen.findByText(designTask.title)).toBeInTheDocument();
  });
});

describe('Tasks page — contextual Delete action', () => {
  it('shows Delete for the authenticated lead on own-department tasks only', async () => {
    stubFetch(taskRoutes(leadUser));
    renderPage(<Tasks />);
    await screen.findByText(techTask.title);
    expect(screen.getByRole('button', { name: `Delete task: ${techTask.title}` })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: `Delete task: ${designTask.title}` })).not.toBeInTheDocument();
  });

  it('shows Delete for a CO_LEAD on own-department tasks', async () => {
    stubFetch(taskRoutes(coleadUser));
    renderPage(<Tasks />);
    await screen.findByText(techTask.title);
    expect(screen.getByRole('button', { name: `Delete task: ${techTask.title}` })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: `Delete task: ${designTask.title}` })).not.toBeInTheDocument();
  });

  it('shows Delete to a cross-department lead ONLY for that lead\'s own-department task', async () => {
    stubFetch(taskRoutes(designLeadUser));
    renderPage(<Tasks />);
    await screen.findByText(techTask.title);
    expect(screen.queryByRole('button', { name: `Delete task: ${techTask.title}` })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: `Delete task: ${designTask.title}` })).toBeInTheDocument();
  });

  it('shows no Delete for a CORE_MEMBER (even for own-department tasks)', async () => {
    stubFetch(taskRoutes(memberUser));
    renderPage(<Tasks />);
    await screen.findByText(techTask.title);
    expect(screen.queryByRole('button', { name: `Delete task: ${techTask.title}` })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: `Delete task: ${designTask.title}` })).not.toBeInTheDocument();
  });

  it('requires confirmation, fires one DELETE, toasts, and refreshes the list', async () => {
    const { calls } = stubFetch(taskRoutes(leadUser));
    renderPage(<Tasks />);
    fireEvent.click(await screen.findByRole('button', { name: `Delete task: ${techTask.title}` }));

    // confirmation dialog appears; nothing is deleted yet
    expect(await screen.findByText(/this cannot be undone/i)).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Delete task' }));
    expect(await screen.findByText('Task deleted')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'DELETE')).toEqual([
      { method: 'DELETE', url: `/api/tasks/${techTask.id}`, body: undefined },
    ]);
    // the listing refreshed after deletion
    expect(calls.filter((c) => c.method === 'GET' && c.url === '/api/tasks').length).toBe(2);
  });

  it('cannot double-fire a deletion while one is in flight', async () => {
    let resolveDelete: () => void = () => undefined;
    const gate = new Promise<null>((res) => { resolveDelete = () => res(null); });
    const { calls } = stubFetch({
      ...taskRoutes(leadUser),
      [`DELETE /api/tasks/${techTask.id}`]: () => gate,
    });
    renderPage(<Tasks />);
    fireEvent.click(await screen.findByRole('button', { name: `Delete task: ${techTask.title}` }));
    const confirm = await screen.findByRole('button', { name: 'Delete task' });

    fireEvent.click(confirm);
    fireEvent.click(confirm); // duplicate attempt while the first is in flight
    resolveDelete();
    await screen.findByText('Task deleted');

    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });

  it('toasts the server error and keeps the list when deletion fails', async () => {
    const { calls } = stubFetch({
      ...taskRoutes(leadUser),
      [`DELETE /api/tasks/${techTask.id}`]: {
        __status: 403,
        error: 'Only the original assigner or a lead of that department can do this',
      },
    });
    renderPage(<Tasks />);
    fireEvent.click(await screen.findByRole('button', { name: `Delete task: ${techTask.title}` }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete task' }));

    expect(await screen.findByText(/original assigner or a lead/i)).toBeInTheDocument();
    // the failed request fired exactly once and the listing still shows the task
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
    expect(await screen.findByText(techTask.title)).toBeInTheDocument();
  });
});
