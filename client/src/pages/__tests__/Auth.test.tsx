// Authentication expiry (Phase 4, T6): a 401 on a NON-auth endpoint means
// the session died mid-use — AuthProvider must clear the user and route to
// /login exactly once per expiry episode, and a 401 on /api/auth/login must
// stay LOCAL to the login form (its own inline error, no redirect handling).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import Tasks from '../Tasks';
import Login from '../Login';
import { useAuth } from '../../auth';
import { SESSION_EXPIRED_EVENT } from '../../api';
import * as socketIoClient from 'socket.io-client';
import type { SocketIOMock } from '../../test/fakeSocket';
import {
  apiRoutes, leadUser, renderRouted, stubFetch, taskCard, techDept,
} from '../../test/harness';
import { closeSocket } from '../../socket';

vi.mock('socket.io-client', async () => (await import('../../test/fakeSocket')).createSocketIOMock());

/** Login route marker that also exposes the live auth user for assertions. */
function LoginProbe() {
  const { user } = useAuth();
  return <div data-testid="login-page">{user ? `user:${user.id}` : 'anonymous'}</div>;
}

/** Router + auth state probe rendered ABOVE the routed tree (never unmounts on navigation). */
function ExpiryProbe() {
  const { user, refreshUser } = useAuth();
  const loc = useLocation();
  const navigate = useNavigate();
  return (
    <div>
      <div data-testid="user">{user ? user.id : 'anonymous'}</div>
      <div data-testid="loc">{loc.pathname}</div>
      <button type="button" onClick={() => { void refreshUser(); }}>reauth</button>
      <button type="button" onClick={() => navigate('/tasks')}>go-tasks</button>
    </div>
  );
}

function countExpiryEvents(): { count: () => number; stop: () => void } {
  let events = 0;
  const listener = () => { events += 1; };
  window.addEventListener(SESSION_EXPIRED_EVENT, listener);
  return { count: () => events, stop: () => window.removeEventListener(SESSION_EXPIRED_EVENT, listener) };
}

beforeEach(() => {
  (socketIoClient as unknown as SocketIOMock).sockets.length = 0;
  closeSocket();
});

describe('Auth expiry — 401 on a data request (T6)', () => {
  it('clears the user and navigates to /login when /api/tasks 401s mid-use', async () => {
    const counter = countExpiryEvents();
    try {
      stubFetch(apiRoutes(leadUser, {
        'GET /api/tasks': { tasks: [taskCard()] },
        // the department filter drives a NEW request while the user is logged in
        'GET /api/tasks?departmentId=d-tech': { __status: 401, error: 'Not authenticated' },
      }));
      renderRouted(
        <Routes>
          <Route path="/tasks" element={<Tasks />} />
          <Route path="/login" element={<LoginProbe />} />
        </Routes>,
        ['/tasks'],
      );
      // logged in, tasks rendered
      expect(await screen.findByText(taskCard().title)).toBeInTheDocument();
      expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();

      // flip the department filter → the fresh request 401s → session expired
      fireEvent.change(screen.getByLabelText('Filter by department'), { target: { value: techDept.id } });

      expect(await screen.findByTestId('login-page')).toBeInTheDocument();
      expect(screen.getByTestId('login-page')).toHaveTextContent('anonymous'); // user cleared
      expect(counter.count()).toBe(1);
    } finally {
      counter.stop();
    }
  });

  it('keeps /api/auth/login 401s local: inline form error, no session-expiry event', async () => {
    const counter = countExpiryEvents();
    try {
      stubFetch({
        'GET /api/auth/me': { __status: 401, error: 'no session' },
        'POST /api/auth/login': { __status: 401, error: 'Invalid email or password' },
      });
      renderRouted(
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/" element={<div data-testid="dashboard">Dashboard</div>} />
        </Routes>,
        ['/login'],
      );

      fireEvent.change(await screen.findByPlaceholderText('you@sdc.dev'), { target: { value: 'lead@test.dev' } });
      fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: 'wrong-password' } });
      fireEvent.click(screen.getByRole('button', { name: /log in/i }));

      // the form shows ITS OWN error and stays put — no redirect handling fired
      expect(await screen.findByText('Invalid email or password')).toBeInTheDocument();
      expect(counter.count()).toBe(0);
      expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument();
      expect(screen.getByPlaceholderText('you@sdc.dev')).toBeInTheDocument();
    } finally {
      counter.stop();
    }
  });
});

describe('Auth expiry — redirect guard and re-arm', () => {
  it('redirects once per expiry episode and re-arms after re-authentication', async () => {
    stubFetch({
      'GET /api/auth/me': { user: leadUser },
      'GET /api/departments': { departments: [] },
      'GET /api/tags': { tags: [] },
    });
    renderRouted(
      <>
        <ExpiryProbe />
        <Routes>
          <Route path="/tasks" element={<div>tasks content</div>} />
          <Route path="/login" element={<div data-testid="login-page">login</div>} />
        </Routes>
      </>,
      ['/tasks'],
    );
    expect(await screen.findByTestId('user')).toHaveTextContent(leadUser.id);

    // burst of two expiry events (parallel fetches 401ing together) → ONE redirect
    act(() => {
      window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
      window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
    });
    expect(await screen.findByTestId('loc')).toHaveTextContent('/login');
    expect(screen.getByTestId('user')).toHaveTextContent('anonymous');

    // walk back to /tasks, re-authenticate → the guard must be re-armed
    fireEvent.click(screen.getByText('go-tasks'));
    expect(await screen.findByTestId('loc')).toHaveTextContent('/tasks');
    fireEvent.click(screen.getByText('reauth'));
    expect(await screen.findByTestId('user')).toHaveTextContent(leadUser.id);

    // the next expiry redirects again
    act(() => { window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT)); });
    expect(await screen.findByTestId('loc')).toHaveTextContent('/login');
    expect(screen.getByTestId('user')).toHaveTextContent('anonymous');
  });
});
