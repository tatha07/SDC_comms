import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth';
import { api } from '../api';
import { useData } from '../hooks';
import { useToast } from '../components/Toast';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import { Card } from '../components/Card';
import { Avatar } from '../components/Avatar';
import { RoleBadge } from '../components/Badge';
import { Select } from '../components/Field';
import Spinner, { LoadingBlock } from '../components/Spinner';
import TaskCard from '../components/TaskCard';
import { Icons } from '../components/icons';
import { Department, STATUS_LABEL, TaskCardDTO, TaskStatus, UserDTO } from '../types';
import { isDeptLeadOf } from '../utils';
import '../styles/pages-core.css';

const STATUS_FILTERS: TaskStatus[] = ['ASSIGNED', 'IN_PROGRESS', 'UNDER_REVIEW', 'CHANGES_REQUESTED', 'COMPLETED'];

const ROLE_ORDER: Record<string, number> = {
  LEAD: 0,
  CO_LEAD: 1,
  CORE_MEMBER: 2,
};

export default function DepartmentDetail() {
  const { slug } = useParams<{ slug: string }>();
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const deptQ = useData<{ departments: Department[] }>('/api/departments');
  const dept = deptQ.data?.departments.find((d) => d.slug === slug) ?? null;
  const tasksQ = useData<{ tasks: TaskCardDTO[] }>(dept ? `/api/tasks?departmentId=${dept.id}` : null, [dept?.id]);
  const usersQ = useData<{ users: UserDTO[] }>(dept ? `/api/users?departmentId=${dept.id}` : null, [dept?.id]);
  const [statusFilter, setStatusFilter] = useState<TaskStatus | ''>('');
  // Hooks stay above every early return (Rules of Hooks) — the delete dialog
  // state must therefore live up here even though it is only used when a
  // department is actually rendered.
  const [pendingDelete, setPendingDelete] = useState<TaskCardDTO | null>(null);
  const [deleting, setDeleting] = useState(false);

  if (deptQ.loading && !deptQ.data) {
    return (
      <div className="page">
        <LoadingBlock label="Loading department…" />
      </div>
    );
  }

  if (deptQ.error && !deptQ.data) {
    return (
      <div className="page">
        <PageHeader title="Department" subtitle="Could not be loaded" />
        <div className="error-banner" role="alert">
          <Icons.alert />
          <span className="error-text">Couldn't load departments. {deptQ.error}</span>
          <Button size="sm" variant="secondary" onClick={deptQ.refresh}>Retry</Button>
        </div>
      </div>
    );
  }

  if (!dept) {
    return (
      <div className="page">
        <PageHeader title="Department not found" subtitle={`No department matches “${slug ?? ''}”.`} />
        <EmptyState
          icon={<Icons.grid />}
          title="Department not found"
          hint="This link does not match any SDC department."
          action={<Link to="/departments" className="btn secondary">Browse departments</Link>}
        />
      </div>
    );
  }

  const tasks = tasksQ.data?.tasks ?? [];
  const filtered = statusFilter ? tasks.filter((t) => t.status === statusFilter) : tasks;
  const members = usersQ.data?.users ?? [];
  const sortedMembers = [...members].sort(
    (a, b) => (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9) || a.name.localeCompare(b.name)
  );
  const memberCount = members.length || dept._count?.users || 0;
  const tasksLoading = tasksQ.loading || (!tasksQ.data && !tasksQ.error);
  const membersLoading = usersQ.loading || (!usersQ.data && !usersQ.error);

  /* Only the lead/co-lead OF THIS department can create tasks for it —
   * the creation form locks itself to their department. */
  const canCreateHere = isDeptLeadOf(user, dept.id);

  /* Contextual deletion — same authority the server enforces: the task's
   * creator or this department's lead team. (The state hooks live above the
   * early returns; only derived logic sits here.) */
  const canDeleteTask = (t: TaskCardDTO) =>
    !!user && (isDeptLeadOf(user, t.department.id) || t.createdById === user.id);

  const confirmDelete = async (): Promise<boolean> => {
    if (deleting || !pendingDelete) return false;
    setDeleting(true);
    try {
      await api.del(`/api/tasks/${pendingDelete.id}`);
      toast.push('Task deleted', 'success');
      tasksQ.refresh();
      return true;
    } catch (e) {
      toast.push((e as Error).message || 'Could not delete task', 'error');
      return false;
    } finally {
      setDeleting(false);
    }
  };

  const subtitleParts = [dept.description, `${memberCount} member${memberCount === 1 ? '' : 's'}`].filter(Boolean);

  return (
    <div className="page">
      <PageHeader
        title={dept.name}
        subtitle={subtitleParts.join(' · ')}
        actions={
          <div className="page-actions-group">
            {canCreateHere && (
              <Button variant="primary" onClick={() => navigate('/tasks/new')} title="Create a task for this department">
                <Icons.plus /> New Task
              </Button>
            )}
            <Link to="/departments" className="btn ghost sm"><Icons.grid /> All departments</Link>
          </div>
        }
      />

      <div className="grid-main-side">
        <Card
          title={`Tasks (${filtered.length}${statusFilter ? ` of ${tasks.length}` : ''})`}
          actions={
            <Select
              aria-label="Filter tasks by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as TaskStatus | '')}
            >
              <option value="">All statuses</option>
              {STATUS_FILTERS.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </Select>
          }
        >
          {tasksLoading ? (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', color: 'var(--muted)', padding: '16px 0' }}>
              <Spinner size={18} /> Loading tasks…
            </div>
          ) : tasksQ.error ? (
            <div className="error-banner" role="alert">
              <Icons.alert />
              <span className="error-text">Couldn't load tasks. {tasksQ.error}</span>
              <Button size="sm" variant="secondary" onClick={tasksQ.refresh}>Retry</Button>
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={<Icons.list />}
              title={statusFilter ? 'No tasks with this status' : 'No tasks yet'}
              hint={statusFilter ? 'Try another status filter.' : 'Tasks created for this department will appear here.'}
            />
          ) : (
            <div className="list-stack">
              {filtered.map((t) => (
                <TaskCard
                  key={t.id}
                  task={t}
                  actions={canDeleteTask(t) ? (
                    <Button
                      variant="danger-soft"
                      size="sm"
                      title={user && t.createdById === user.id ? 'Delete this task' : 'Leads of the department can delete tasks'}
                      aria-label={`Delete task: ${t.title}`}
                      onClick={() => setPendingDelete(t)}
                    >
                      <Icons.trash /> Delete
                    </Button>
                  ) : undefined}
                />
              ))}
            </div>
          )}
        </Card>

        <Card title={`Members (${sortedMembers.length})`}>
          {membersLoading ? (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', color: 'var(--muted)', padding: '16px 0' }}>
              <Spinner size={18} /> Loading members…
            </div>
          ) : usersQ.error ? (
            <div className="error-banner" role="alert">
              <Icons.alert />
              <span className="error-text">Couldn't load members. {usersQ.error}</span>
              <Button size="sm" variant="secondary" onClick={usersQ.refresh}>Retry</Button>
            </div>
          ) : sortedMembers.length === 0 ? (
            <EmptyState
              icon={<Icons.users />}
              title="No members"
              hint="This department has no members yet."
            />
          ) : (
            <div>
              {sortedMembers.map((u) => (
                <div key={u.id} className="roster-row">
                  <Avatar name={u.name} />
                  <div className="r-info">
                    <div className="r-name">{u.name} <RoleBadge role={u.role} /></div>
                    <div className="r-email">{u.email}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <ConfirmModal
        open={!!pendingDelete}
        onClose={() => setPendingDelete(null)}
        title="Delete task"
        message={<>Permanently delete <b>“{pendingDelete?.title}”</b> and its subtasks and discussion? This cannot be undone.</>}
        confirmLabel="Delete task"
        danger
        onSubmit={confirmDelete}
      />
    </div>
  );
}
