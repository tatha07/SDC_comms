// DepartmentDetail: the New Task action appears only for the lead/co-lead of THAT
// department; the task list carries the same contextual Delete authority as the
// main Tasks listing.
import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import DepartmentDetail from '../DepartmentDetail';
import {
  apiRoutes, renderRouted, stubFetch, taskCard, techDept,
  leadUser, coleadUser, memberUser, designLeadUser,
} from '../../test/harness';

const deptTask = taskCard({ id: 't-dept', title: 'Tech-department task' });

function deptRoutes(user: typeof leadUser | null) {
  return apiRoutes(user, {
    [`GET /api/tasks?departmentId=${techDept.id}`]: { tasks: [deptTask] },
    [`GET /api/users?departmentId=${techDept.id}`]: { users: [] },
  });
}

function renderDept(user: typeof leadUser | null) {
  stubFetch(deptRoutes(user));
  renderRouted(
    <Routes>
      <Route path="/departments/:slug" element={<DepartmentDetail />} />
    </Routes>,
    ['/departments/technical'],
  );
}

describe('DepartmentDetail — New Task action', () => {
  it('shows New Task to the department\'s LEAD', async () => {
    renderDept(leadUser);
    expect(await screen.findByRole('button', { name: /new task/i })).toBeInTheDocument();
  });

  it('shows New Task to the department\'s CO_LEAD', async () => {
    renderDept(coleadUser);
    expect(await screen.findByRole('button', { name: /new task/i })).toBeInTheDocument();
  });

  it('shows no New Task to a core member of the department', async () => {
    renderDept(memberUser);
    await screen.findByText(deptTask.title);
    expect(screen.queryByRole('button', { name: /new task/i })).not.toBeInTheDocument();
  });

  it('shows no New Task to a lead from a different department', async () => {
    renderDept(designLeadUser);
    await screen.findByText(deptTask.title);
    expect(screen.queryByRole('button', { name: /new task/i })).not.toBeInTheDocument();
  });
});

describe('DepartmentDetail — contextual Delete action', () => {
  it('shows Delete to the department lead for the department\'s tasks', async () => {
    renderDept(leadUser);
    expect(await screen.findByRole('button', { name: `Delete task: ${deptTask.title}` })).toBeInTheDocument();
  });

  it('shows Delete to the department co-lead (co-lead parity)', async () => {
    renderDept(coleadUser);
    expect(await screen.findByRole('button', { name: `Delete task: ${deptTask.title}` })).toBeInTheDocument();
  });

  it('shows no Delete to core members', async () => {
    renderDept(memberUser);
    await screen.findByText(deptTask.title);
    expect(screen.queryByRole('button', { name: `Delete task: ${deptTask.title}` })).not.toBeInTheDocument();
  });
});
