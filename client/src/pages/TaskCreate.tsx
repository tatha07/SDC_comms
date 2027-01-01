import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { api } from '../api';
import { useData } from '../hooks';
import { useToast } from '../components/Toast';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import { Field, Input, Select, Textarea } from '../components/Field';
import TagPicker from '../components/TagPicker';
import UserPicker from '../components/UserPicker';
import { Icons } from '../components/icons';
import { Department, ProjectDTO, Tag, TaskDetailDTO, UserDTO, isLeadershipRole } from '../types';
import { isDevAccount, isLeadTeam } from '../utils';
import '../styles/pages-tasks.css';

interface SubtaskDraft {
  key: number;
  title: string;
  assigneeId: string;
}

let rowKey = 1;

export default function TaskCreate() {
  const { user, loading: authLoading } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [deadline, setDeadline] = useState('');
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [assigneeIds, setAssigneeIds] = useState<string[]>([]);
  const [coordinatorId, setCoordinatorId] = useState<string | null>(null);
  const [defineSubtasks, setDefineSubtasks] = useState(false);
  const [subtasks, setSubtasks] = useState<SubtaskDraft[]>([]);
  const [projectId, setProjectId] = useState('');
  const [titleErr, setTitleErr] = useState<string | null>(null);
  const [assigneesErr, setAssigneesErr] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const { data: departmentsData } = useData<{ departments: Department[] }>('/api/departments');
  const { data: tagsData } = useData<{ tags: Tag[] }>('/api/tags');
  const { data: projectsData } = useData<{ projects: ProjectDTO[] }>('/api/projects');
  const departments = departmentsData?.departments ?? [];
  const tags = tagsData?.tags ?? [];
  const deptProjects = (projectsData?.projects ?? []).filter((p) => p.department.id === departmentId);

  // LEAD / CO_LEAD may only create in their own department — the ONE exception is the
  // seeded dev account, whose club-wide powers unlock every department here.
  const isLockedDept = isLeadTeam(user) && !isDevAccount(user);

  // Core members cannot create tasks — bounce them back with a toast.
  useEffect(() => {
    if (!authLoading && user && !isLeadershipRole(user.role)) {
      toast.push('Only leads and co-leads can create tasks', 'error');
      navigate('/tasks', { replace: true });
    }
  }, [authLoading, user, navigate, toast]);

  // Leads/co-leads are locked to their own department (the dev account picks freely).
  useEffect(() => {
    if (user && isLeadTeam(user) && !isDevAccount(user)) {
      setDepartmentId(user.department?.id ?? '');
    }
  }, [user]);

  const { data: usersData, loading: usersLoading } = useData<{ users: UserDTO[] }>(
    departmentId ? `/api/users?departmentId=${departmentId}` : null
  );
  // Memoize the fallback so `users` keeps a stable identity and the
  // userById map below is not rebuilt on every render while usersData is null.
  const users = useMemo(() => usersData?.users ?? [], [usersData]);
  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const coordinatorName = coordinatorId ? userById.get(coordinatorId)?.name ?? null : null;

  const changeDepartment = (id: string) => {
    if (isLockedDept) return;
    setDepartmentId(id);
    setAssigneeIds([]);
    setCoordinatorId(null);
    setProjectId('');
    setSubtasks((rows) => rows.map((r) => ({ ...r, assigneeId: '' })));
  };

  const addSubtaskRow = () => {
    setSubtasks((rows) => [...rows, { key: rowKey++, title: '', assigneeId: '' }]);
  };
  const removeSubtaskRow = (key: number) => {
    setSubtasks((rows) => rows.filter((r) => r.key !== key));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const t = title.trim();
    if (!t) { setTitleErr('Title is required'); return; }
    if (!departmentId) { toast.push('Select a department', 'error'); return; }
    if (assigneeIds.length === 0) { setAssigneesErr('Select at least one member to assign'); return; }
    if (submitting) return;

    setSubmitting(true);
    setTitleErr(null);
    setAssigneesErr(null);
    try {
      const body: Record<string, unknown> = {
        title: t,
        description: description.trim(),
        departmentId,
        assigneeIds,
      };
      if (deadline) body.deadline = new Date(deadline).toISOString();
      if (projectId) body.projectId = projectId;
      if (tagIds.length > 0) body.tagIds = tagIds;
      if (coordinatorId && assigneeIds.includes(coordinatorId)) body.coordinatorId = coordinatorId;
      const rows = subtasks.filter((r) => r.title.trim());
      if (defineSubtasks && rows.length > 0) {
        body.subtasks = rows.map((r) => ({
          title: r.title.trim(),
          ...(r.assigneeId ? { assigneeId: r.assigneeId } : {}),
        }));
      }
      const d = await api.post<{ task: TaskDetailDTO }>('/api/tasks', body);
      toast.push('Task created and assigned', 'success');
      navigate(`/tasks/${d.task.id}`);
    } catch (err) {
      toast.push((err as Error).message || 'Could not create task', 'error');
      setSubmitting(false);
    }
  };

  if (authLoading || !user || !isLeadershipRole(user.role)) {
    return <div className="page"><PageHeader title="New Task" subtitle="Checking your access…" /></div>;
  }

  return (
    <div className="page">
      <PageHeader
        title="New Task"
        subtitle="Assign work to members of a department — you keep creator-level control"
        actions={<Button onClick={() => navigate('/tasks')}>Cancel</Button>}
      />

      <form className="create-form" onSubmit={submit}>
        <div className="card">
          <div className="card-head">
            <div className="card-title">Task details</div>
          </div>

          <Field label="Title" error={titleErr}>
            <Input
              value={title}
              onChange={(e) => { setTitle(e.target.value); if (titleErr) setTitleErr(null); }}
              placeholder="e.g. Build the club website landing page"
              autoFocus
            />
          </Field>

          <Field label="Description" hint="What needs to be done, links, requirements…">
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe the work for the assignees…"
            />
          </Field>

          <div className="form-row">
            <Field
              label="Department"
              hint={isLockedDept && user.department
                ? `You can only create tasks in your department (${user.department.name})`
                : 'The department this task belongs to'}
            >
              <Select value={departmentId} onChange={(e) => changeDepartment(e.target.value)} disabled={isLockedDept}>
                {(isLockedDept ? departments.filter((d) => d.id === user.department?.id) : departments).map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
                {isLockedDept && departments.length === 0 && user.department && (
                  <option value={user.department.id}>{user.department.name}</option>
                )}
              </Select>
            </Field>

            <Field label="Deadline" hint="Optional — reminders fire within 48h">
              <Input
                type="datetime-local"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
              />
            </Field>
          </div>

          {deptProjects.length > 0 && (
            <Field label="Project (optional)" hint="Group this task under a running project or initiative">
              <Select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">No project</option>
                {deptProjects.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </Select>
            </Field>
          )}

          <Field label="Tags" hint="Optional — filter tasks by tags later">
            <TagPicker tags={tags} selected={tagIds} onChange={setTagIds} canCreate />
          </Field>
        </div>

        <div className="card" style={{ marginTop: 16 }}>
          <div className="card-head">
            <div className="card-title">Assignees</div>
          </div>

          <Field
            label="Members"
            hint="Only members of the selected department are listed"
            error={assigneesErr}
          >
            {usersLoading ? (
              <div className="muted small">Loading members…</div>
            ) : users.length === 0 ? (
              <div className="muted small">No members found in this department.</div>
            ) : (
              <UserPicker
                users={users}
                selected={assigneeIds}
                onChange={setAssigneeIds}
                coordinatorId={coordinatorId}
                onCoordinatorChange={setCoordinatorId}
              />
            )}
          </Field>

          <div className="preview-chips">
            <span className="tag-chip">
              {assigneeIds.length === 1 ? '1 assignee' : `${assigneeIds.length} assignees`}
            </span>
            {coordinatorName && <span className="tag-chip">Coordinator: {coordinatorName}</span>}
          </div>
        </div>

        <div className="card" style={{ marginTop: 16 }}>
          <div className="card-head">
            <div className="card-title">Responsibilities</div>
          </div>

          <div className="collapsible-box">
            <label className="collapsible-head check-line">
              <input
                type="checkbox"
                checked={defineSubtasks}
                onChange={(e) => {
                  setDefineSubtasks(e.target.checked);
                  if (e.target.checked && subtasks.length === 0) addSubtaskRow();
                }}
              />
              Define responsibilities now (optional)
            </label>

            {defineSubtasks ? (
              <>
                <div className="subtask-editor-rows">
                  {subtasks.map((row, i) => (
                    <div key={row.key} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <span className="subtask-editor-idx">{i + 1}.</span>
                      <div className="subtask-editor-row" style={{ flex: 1 }}>
                        <Input
                          value={row.title}
                          onChange={(e) => setSubtasks((rows) =>
                            rows.map((r) => (r.key === row.key ? { ...r, title: e.target.value } : r)))}
                          placeholder="Responsibility title (e.g. Design the hero section)"
                        />
                        <Select
                          value={row.assigneeId}
                          onChange={(e) => setSubtasks((rows) =>
                            rows.map((r) => (r.key === row.key ? { ...r, assigneeId: e.target.value } : r)))}
                        >
                          <option value="">Unassigned</option>
                          {assigneeIds.map((uid) => {
                            const u = userById.get(uid);
                            return u ? <option key={uid} value={uid}>{u.name}</option> : null;
                          })}
                        </Select>
                      </div>
                      <Button variant="ghost" size="sm" onClick={() => removeSubtaskRow(row.key)} title="Remove responsibility">
                        <Icons.x />
                      </Button>
                    </div>
                  ))}
                </div>
                <div style={{ marginTop: 10 }}>
                  <Button variant="secondary" size="sm" onClick={addSubtaskRow} disabled={assigneeIds.length === 0}
                    title={assigneeIds.length === 0 ? 'Select assignees first' : undefined}>
                    <Icons.plus /> Add responsibility
                  </Button>
                </div>
              </>
            ) : (
              <div className="collapsible-hint">
                Skip this and the coordinator can break the work down into subtasks later on the task page.
              </div>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
          <Button variant="primary" type="submit" loading={submitting}>
            <Icons.send /> Create task
          </Button>
          <Button onClick={() => navigate('/tasks')} disabled={submitting}>Cancel</Button>
        </div>
      </form>
    </div>
  );
}
