import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import EmptyState from '../components/EmptyState';
import { Card } from '../components/Card';
import { Avatar } from '../components/Avatar';
import { RoleBadge } from '../components/Badge';
import { Select } from '../components/Field';
import Spinner, { LoadingBlock } from '../components/Spinner';
import TaskCard from '../components/TaskCard';
import { Icons } from '../components/icons';
import { useData } from '../hooks';
import { Department, STATUS_LABEL, TaskCardDTO, TaskStatus, UserDTO } from '../types';
import '../styles/pages-core.css';

const STATUS_FILTERS: TaskStatus[] = ['ASSIGNED', 'IN_PROGRESS', 'UNDER_REVIEW', 'CHANGES_REQUESTED', 'COMPLETED'];

const ROLE_ORDER: Record<string, number> = {
  DEPT_LEAD: 0,
  DEPT_CO_LEAD: 1,
  MANAGEMENT: 2,
  MEMBER: 3,
};

export default function DepartmentDetail() {
  const { slug } = useParams<{ slug: string }>();
  const deptQ = useData<{ departments: Department[] }>('/api/departments');
  const dept = deptQ.data?.departments.find((d) => d.slug === slug) ?? null;
  const tasksQ = useData<{ tasks: TaskCardDTO[] }>(dept ? `/api/tasks?departmentId=${dept.id}` : null, [dept?.id]);
  const usersQ = useData<{ users: UserDTO[] }>(dept ? `/api/users?departmentId=${dept.id}` : null, [dept?.id]);
  const [statusFilter, setStatusFilter] = useState<TaskStatus | ''>('');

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

  const subtitleParts = [dept.description, `${memberCount} member${memberCount === 1 ? '' : 's'}`].filter(Boolean);

  return (
    <div className="page">
      <PageHeader
        title={dept.name}
        subtitle={subtitleParts.join(' · ')}
        actions={<Link to="/departments" className="btn ghost sm"><Icons.grid /> All departments</Link>}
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
              {filtered.map((t) => <TaskCard key={t.id} task={t} />)}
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
    </div>
  );
}
