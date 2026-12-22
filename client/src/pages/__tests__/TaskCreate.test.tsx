// TaskCreate: the creation form must default to — and lock to — the authenticated
// lead/co-lead's own department, and bounce core members with an explanation.
import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import TaskCreate from '../TaskCreate';
import Tasks from '../Tasks';
import { apiRoutes, renderPage, renderRouted, stubFetch, leadUser, memberUser, coleadUser } from '../../test/harness';

const techId = leadUser.department?.id ?? 'd-tech';

const extra = {
  'GET /api/projects': { projects: [] },
  [`GET /api/users?departmentId=${techId}`]: { users: [] },
  'GET /api/tasks': { tasks: [] },
};

describe('TaskCreate — department defaulting and locking', () => {
  it('defaults the department to the LEAD\'s own department and locks it', async () => {
    stubFetch(apiRoutes(leadUser, extra));
    renderPage(<TaskCreate />, ['/tasks/new']);
    const select = await screen.findByRole('combobox'); // the department select is the only one pre-assignment
    expect(select).toBeDisabled();
    expect(select).toHaveValue(techId);
    // only the lead's department is offered — no cross-department creation
    expect(screen.getAllByRole('option')).toHaveLength(1);
  });

  it('defaults and locks the department for a CO_LEAD identically', async () => {
    stubFetch(apiRoutes(coleadUser, extra));
    renderPage(<TaskCreate />, ['/tasks/new']);
    const select = await screen.findByRole('combobox');
    expect(select).toBeDisabled();
    expect(select).toHaveValue(techId);
    expect(screen.getAllByRole('option')).toHaveLength(1);
  });

  it('bounces a CORE_MEMBER with an explanatory toast and routes them back', async () => {
    stubFetch(apiRoutes(memberUser, extra));
    renderRouted(
      <Routes>
        <Route path="/tasks" element={<Tasks />} />
        <Route path="/tasks/new" element={<TaskCreate />} />
      </Routes>,
      ['/tasks/new'],
    );
    expect(await screen.findByText('Only leads and co-leads can create tasks')).toBeInTheDocument();
    // routed back to the tasks listing — no creation form remains
    expect(await screen.findByRole('heading', { name: 'Tasks' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /create task/i })).not.toBeInTheDocument();
  });
});
