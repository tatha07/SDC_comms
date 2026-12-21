import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth';
import { useData } from '../hooks';
import { useToast } from '../components/Toast';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import { Select, Input } from '../components/Field';
import EmptyState from '../components/EmptyState';
import { LoadingBlock } from '../components/Spinner';
import TaskCard from '../components/TaskCard';
import { Icons } from '../components/icons';
import { Department, STATUS_LABEL, Tag, TaskCardDTO, TaskStatus, isLeadershipRole } from '../types';
import '../styles/pages-tasks.css';

const STATUS_KEYS = Object.keys(STATUS_LABEL) as TaskStatus[];

export default function Tasks() {
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const projectId = searchParams.get('projectId') ?? '';

  const [departmentId, setDepartmentId] = useState('');
  const [status, setStatus] = useState('');
  const [tagId, setTagId] = useState('');
  const [mine, setMine] = useState(false);
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');

  // Debounce the search input (~300ms) into the applied query value.
  useEffect(() => {
    const t = setTimeout(() => setQ(qInput), 300);
    return () => clearTimeout(t);
  }, [qInput]);

  const { data: departmentsData } = useData<{ departments: Department[] }>('/api/departments');
  const { data: tagsData } = useData<{ tags: Tag[] }>('/api/tags');
  const departments = departmentsData?.departments ?? [];
  const tags = tagsData?.tags ?? [];

  const path = (() => {
    const params = new URLSearchParams();
    if (departmentId) params.set('departmentId', departmentId);
    if (status) params.set('status', status);
    if (tagId) params.set('tagId', tagId);
    if (q.trim()) params.set('q', q.trim());
    if (mine) params.set('mine', '1');
    if (projectId) params.set('projectId', projectId);
    const qs = params.toString();
    return qs ? `/api/tasks?${qs}` : '/api/tasks';
  })();

  const { data, loading, error, refresh } = useData<{ tasks: TaskCardDTO[] }>(path);
  const tasks = data?.tasks ?? [];

  const clearProjectFilter = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('projectId');
    setSearchParams(next, { replace: true });
    toast.push('Project filter cleared', 'default');
  };

  const hasActiveFilters = !!(departmentId || status || tagId || q.trim() || mine || projectId);

  return (
    <div className="page">
      <PageHeader
        title="Tasks"
        subtitle="All tasks across SDC departments — cross-department tasks are read-only"
        actions={
          user && isLeadershipRole(user.role) ? (
            <Button variant="primary" onClick={() => navigate('/tasks/new')}>
              <Icons.plus /> New Task
            </Button>
          ) : undefined
        }
      />

      <div className="filter-bar">
        <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} aria-label="Filter by department">
          <option value="">All departments</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </Select>

        <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
          <option value="">All statuses</option>
          {STATUS_KEYS.map((s) => (
            <option key={s} value={s}>{STATUS_LABEL[s]}</option>
          ))}
        </Select>

        <Select value={tagId} onChange={(e) => setTagId(e.target.value)} aria-label="Filter by tag">
          <option value="">All tags</option>
          {tags.map((t) => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </Select>

        <Input
          className="search"
          placeholder="Search tasks…"
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
          aria-label="Search tasks"
        />

        <button
          type="button"
          className={`filter-chip ${mine ? 'on' : ''}`}
          onClick={() => setMine((m) => !m)}
          title="Show only tasks assigned to you"
        >
          <Icons.user /> Assigned to me
        </button>

        {projectId && (
          <span className="filter-chip on project-filter-chip" title="Filtered by project">
            <Icons.folder /> Project filter
            <button type="button" className="chip-x" onClick={clearProjectFilter} aria-label="Clear project filter" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', display: 'inline-flex', padding: 0 }}>
              <Icons.x />
            </button>
          </span>
        )}
      </div>

      {loading && !data ? (
        <LoadingBlock label="Loading tasks…" />
      ) : error && !data ? (
        <EmptyState
          icon={<Icons.alert />}
          title="Could not load tasks"
          hint={error}
          action={<Button onClick={() => refresh()}>Retry</Button>}
        />
      ) : error && data ? (
        <EmptyState
          icon={<Icons.alert />}
          title="Could not refresh tasks"
          hint={error}
          action={<Button onClick={() => refresh()}>Retry</Button>}
        />
      ) : (
        <>
          <div className="result-count">
            {tasks.length === 1 ? '1 task' : `${tasks.length} tasks`}
            {loading && data ? ' — refreshing…' : ''}
          </div>

          {tasks.length === 0 ? (
            <EmptyState
              icon={<Icons.list />}
              title={hasActiveFilters ? 'No tasks match these filters' : 'No tasks yet'}
              hint={hasActiveFilters
                ? 'Try adjusting or clearing the filters above.'
                : 'Tasks created by leadership will appear here.'}
              action={hasActiveFilters ? (
                <Button onClick={() => {
                  setDepartmentId(''); setStatus(''); setTagId(''); setMine(false); setQInput(''); setQ('');
                  if (projectId) {
                    const next = new URLSearchParams(searchParams);
                    next.delete('projectId');
                    setSearchParams(next, { replace: true });
                  }
                }}>
                  Clear filters
                </Button>
              ) : undefined}
            />
          ) : (
            <div className="list-stack">
              {tasks.map((t) => (
                <TaskCard key={t.id} task={t} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
