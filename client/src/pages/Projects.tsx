import { FormEvent, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { api } from '../api';
import { useData } from '../hooks';
import { useToast } from '../components/Toast';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import Modal from '../components/Modal';
import EmptyState from '../components/EmptyState';
import { LoadingBlock } from '../components/Spinner';
import { DeadlineChip } from '../components/TaskCard';
import { Icons } from '../components/icons';
import { Field, Input, Select, Textarea } from '../components/Field';
import { Department, ProjectDTO, isLeadershipRole } from '../types';
import { fmtDate, isDeptLeadOf, isDevAccount, isLeadTeam } from '../utils';
import '../styles/pages-tasks.css';

function NewProjectModal({ open, onClose, departments, onDone }: {
  open: boolean; onClose: () => void; departments: Department[];
  onDone: (body: Record<string, unknown>) => Promise<boolean>;
}) {
  const { user } = useAuth();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [deadline, setDeadline] = useState('');
  const [busy, setBusy] = useState(false);
  const [nameErr, setNameErr] = useState<string | null>(null);

  // Leads/co-leads create projects in their own department only — the seeded dev
  // account's club-wide powers unlock every department here.
  const isLockedDept = isLeadTeam(user) && !isDevAccount(user);

  useEffect(() => {
    if (open) {
      setName(''); setDescription(''); setDeadline('');
      setDepartmentId(isLockedDept ? (user?.department?.id ?? '') : (departments[0]?.id ?? ''));
      setBusy(false); setNameErr(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, departments.length, user?.department?.id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) { setNameErr('Name is required'); return; }
    if (!departmentId || busy) return;
    setBusy(true);
    const body: Record<string, unknown> = { name: n, description: description.trim(), departmentId };
    if (deadline) body.deadline = new Date(deadline).toISOString();
    const ok = await onDone(body);
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <Modal open={open} onClose={busy ? () => undefined : onClose} title="New project"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" form="new-project-form" type="submit" loading={busy} disabled={!name.trim()}>
            <Icons.plus /> Create project
          </Button>
        </>
      }>
      <form id="new-project-form" onSubmit={submit}>
        <Field label="Name" error={nameErr}>
          <Input
            value={name}
            onChange={(e) => { setName(e.target.value); if (nameErr) setNameErr(null); }}
            placeholder="e.g. Club Website Revamp"
            autoFocus
          />
        </Field>
        <Field label="Description" hint="Optional">
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What is this project about?" />
        </Field>
        <div className="form-row">
          <Field
            label="Department"
            hint={isLockedDept && user?.department
              ? `You can only create projects in your department (${user.department.name})`
              : undefined}
          >
            <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} disabled={isLockedDept}>
              {(isLockedDept
                ? departments.filter((d) => d.id === user?.department?.id)
                : departments
              ).map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
              {isLockedDept && departments.length === 0 && user?.department && (
                <option value={user.department.id}>{user.department.name}</option>
              )}
            </Select>
          </Field>
          <Field label="Deadline" hint="Optional">
            <Input type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
          </Field>
        </div>
      </form>
    </Modal>
  );
}

function MilestoneForm({ projectId, onDone }: { projectId: string; onDone: (fn: () => Promise<unknown>) => Promise<boolean> }) {
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [busy, setBusy] = useState(false);

  const add = async () => {
    const t = title.trim();
    if (!t || busy) return;
    setBusy(true);
    const body: Record<string, unknown> = { title: t };
    if (dueDate) body.dueDate = new Date(`${dueDate}T00:00:00`).toISOString();
    const ok = await onDone(() => api.post(`/api/projects/${projectId}/milestones`, body));
    setBusy(false);
    if (ok) { setTitle(''); setDueDate(''); }
  };

  return (
    <div className="milestone-form">
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="New milestone title (e.g. Beta launch)"
      />
      <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} aria-label="Milestone due date" />
      <Button variant="secondary" size="sm" loading={busy} disabled={!title.trim()} onClick={add}>
        <Icons.plus /> Add milestone
      </Button>
    </div>
  );
}

function ProjectCard({ project, canManage, refresh }: {
  project: ProjectDTO; canManage: boolean; refresh: () => void;
}) {
  const toast = useToast();
  const [showForm, setShowForm] = useState(false);

  const addMilestone = async (fn: () => Promise<unknown>): Promise<boolean> => {
    try {
      await fn();
      toast.push('Milestone added', 'success');
      refresh();
      return true;
    } catch (e) {
      toast.push((e as Error).message || 'Could not add milestone', 'error');
      return false;
    }
  };

  return (
    <div className="card">
      <div className="card-head">
        <div>
          <div className="card-title">{project.name}</div>
          <div className="card-head-chips">
            <span className="tag-chip">{project.department.name}</span>
            <DeadlineChip iso={project.deadline} />
          </div>
        </div>
        <Link className="project-tasks-link" to={`/tasks?projectId=${project.id}`}>
          {project.taskCount === 1 ? '1 task' : `${project.taskCount} tasks`}
        </Link>
      </div>

      <div className="card-body">
        {project.description && <p className="project-desc">{project.description}</p>}

        <div className="section-label" style={{ marginTop: project.description ? 0 : -6 }}>Milestones</div>
        {project.milestones.length === 0 ? (
          <div className="muted small">No milestones yet.</div>
        ) : (
          project.milestones.map((m) => {
            const overdue = m.dueDate ? new Date(m.dueDate).getTime() < Date.now() : false;
            return (
              <div key={m.id} className={`milestone-row ${overdue ? 'overdue' : ''}`}>
                <span className="milestone-dot" />
                <span className="milestone-title" style={{ fontSize: 13 }}>{m.title}</span>
                {m.dueDate && (
                  <span className="milestone-date"><Icons.calendar /> {fmtDate(m.dueDate)}</span>
                )}
              </div>
            );
          })
        )}

        {canManage && (
          <div style={{ marginTop: 10 }}>
            {showForm ? (
              <MilestoneForm projectId={project.id} onDone={addMilestone} />
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setShowForm(true)}>
                <Icons.plus /> Add milestone
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="card-footer">
        <span className="muted small">created by {project.creatorName} · {fmtDate(project.createdAt)}</span>
      </div>
    </div>
  );
}

export default function Projects() {
  const { user } = useAuth();
  const toast = useToast();
  const { data, loading, error, refresh } = useData<{ projects: ProjectDTO[] }>('/api/projects');
  const { data: departmentsData } = useData<{ departments: Department[] }>('/api/departments');
  const departments = departmentsData?.departments ?? [];
  const [newOpen, setNewOpen] = useState(false);

  const isLeadership = !!user && isLeadershipRole(user.role);

  const createProject = async (body: Record<string, unknown>): Promise<boolean> => {
    try {
      await api.post('/api/projects', body);
      toast.push('Project created', 'success');
      refresh();
      return true;
    } catch (e) {
      toast.push((e as Error).message || 'Could not create project', 'error');
      return false;
    }
  };

  const canManageProject = (p: ProjectDTO) => isDeptLeadOf(user, p.department.id);

  return (
    <div className="page">
      <PageHeader
        title="Projects & Initiatives"
        subtitle="Group related tasks into projects and track them with milestones"
        actions={isLeadership ? (
          <Button variant="primary" onClick={() => setNewOpen(true)}><Icons.plus /> New Project</Button>
        ) : undefined}
      />

      {loading && !data ? (
        <LoadingBlock label="Loading projects…" />
      ) : error && !data ? (
        <EmptyState
          icon={<Icons.alert />}
          title="Could not load projects"
          hint={error}
          action={<Button onClick={() => refresh()}>Retry</Button>}
        />
      ) : !data || (data.projects.length === 0) ? (
        <EmptyState
          icon={<Icons.folder />}
          title="No projects yet"
          hint={isLeadership
            ? 'Create the first project to group related tasks together.'
            : 'Projects group related tasks — leadership can create them.'}
          action={isLeadership ? (
            <Button variant="primary" onClick={() => setNewOpen(true)}><Icons.plus /> New Project</Button>
          ) : undefined}
        />
      ) : (
        <div className="grid cols-2">
          {data.projects.map((p) => (
            <ProjectCard key={p.id} project={p} canManage={canManageProject(p)} refresh={refresh} />
          ))}
        </div>
      )}

      {isLeadership && (
        <NewProjectModal
          open={newOpen}
          onClose={() => setNewOpen(false)}
          departments={departments}
          onDone={createProject}
        />
      )}
    </div>
  );
}
