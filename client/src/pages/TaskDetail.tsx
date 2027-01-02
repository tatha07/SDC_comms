import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth';
import { api } from '../api';
import { useData } from '../hooks';
import { getSocket, joinTaskRoom, leaveTaskRoom } from '../socket';
import { useToast } from '../components/Toast';
import Button from '../components/Button';
import Modal from '../components/Modal';
import ConfirmModal from '../components/ConfirmModal';
import Tabs from '../components/Tabs';
import EmptyState from '../components/EmptyState';
import { LoadingBlock } from '../components/Spinner';
import { StatusBadge } from '../components/Badge';
import { Avatar } from '../components/Avatar';
import { TagChips } from '../components/TagChip';
import TagPicker from '../components/TagPicker';
import UserPicker from '../components/UserPicker';
import { DeadlineChip } from '../components/TaskCard';
import ProgressBar from '../components/ProgressBar';
import { Icons } from '../components/icons';
import { Field, Input, Select, Textarea } from '../components/Field';
import {
  ActivityDTO, MessageDTO, ROLE_LABEL, SubtaskDTO, Tag, TaskAssignmentDTO, TaskDetailDTO, UserDTO,
} from '../types';
import { isDeptLeadOf, relTime } from '../utils';
import '../styles/pages-tasks.css';

/* ---------- helpers ---------- */

function isoToLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function snippet(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > 80 ? `${flat.slice(0, 80)}…` : flat;
}

function activityIcon(type: string) {
  if (type === 'CREATED' || type === 'TASK_CREATED') return <Icons.plus />;
  if (type === 'SUBMITTED' || type === 'TASK_SUBMITTED' || type === 'ASSIGNMENT_SUBMITTED') return <Icons.send />;
  if (type === 'APPROVED' || type === 'TASK_APPROVED') return <Icons.checkCircle />;
  if (type === 'REJECTED' || type === 'ASSIGNMENT_REJECTED') return <Icons.alert />;
  if (type === 'CHANGES_REQUESTED') return <Icons.alert />;
  if (type.startsWith('SUBTASK')) return <Icons.layers />;
  if (type === 'UPDATED' || type === 'TASK_UPDATED') return <Icons.edit />;
  if (type === 'DELETED' || type === 'TASK_DELETED') return <Icons.trash />;
  if (type === 'COORDINATOR_SET') return <Icons.star />;
  return <Icons.activity />;
}

/* ---------- generic small modals ---------- */

function NoteModal({ open, onClose, title, label, hint, placeholder, confirmLabel, onSubmit }: {
  open: boolean; onClose: () => void; title: string; label: string; hint?: string;
  placeholder?: string; confirmLabel: string; onSubmit: (note: string) => Promise<boolean>;
}) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setNote(''); setBusy(false); } }, [open]);
  const valid = note.trim().length >= 3;
  const run = async () => {
    if (!valid || busy) return;
    setBusy(true);
    const ok = await onSubmit(note.trim());
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Modal open={open} onClose={busy ? () => undefined : onClose} title={title}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!valid} onClick={run}>{confirmLabel}</Button>
        </>
      }>
      <Field label={label} hint={hint ?? 'Minimum 3 characters'}>
        <Textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={placeholder}
          className={note.length > 0 && !valid ? 'error' : ''}
          autoFocus
        />
      </Field>
    </Modal>
  );
}

/* ---------- feature modals ---------- */

function EditTaskModal({ open, onClose, task, tags, onSubmit }: {
  open: boolean; onClose: () => void; task: TaskDetailDTO; tags: Tag[];
  onSubmit: (patch: Record<string, unknown>) => Promise<boolean>;
}) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description ?? '');
  const [deadline, setDeadline] = useState('');
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [titleErr, setTitleErr] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTitle(task.title);
      setDescription(task.description ?? '');
      setDeadline(isoToLocalInput(task.deadline));
      setTagIds(task.tags.map((t) => t.id));
      setBusy(false);
      setTitleErr(null);
    }
  }, [open, task]);

  const save = async () => {
    const t = title.trim();
    if (!t) { setTitleErr('Title is required'); return; }
    if (busy) return;
    setBusy(true);
    const ok = await onSubmit({
      title: t,
      description: description.trim(),
      deadline: deadline ? new Date(deadline).toISOString() : null,
      tagIds,
    });
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <Modal open={open} onClose={busy ? () => undefined : onClose} title="Edit task" wide
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!title.trim()} onClick={save}>Save changes</Button>
        </>
      }>
      <Field label="Title" error={titleErr}>
        <Input value={title} onChange={(e) => { setTitle(e.target.value); if (titleErr) setTitleErr(null); }} />
      </Field>
      <Field label="Description">
        <Textarea value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field label="Deadline" hint="Optional — clear to remove">
        <Input type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
      </Field>
      <Field label="Tags">
        <TagPicker tags={tags} selected={tagIds} onChange={setTagIds} canCreate />
      </Field>
    </Modal>
  );
}

function AssigneesModal({ open, onClose, task, run, canManageAssignees }: {
  open: boolean; onClose: () => void; task: TaskDetailDTO;
  run: (fn: () => Promise<unknown>, okMsg: string) => Promise<boolean>;
  /** Creator manages assignees + coordinator; a department lead (non-creator) only sets/clears the coordinator. */
  canManageAssignees: boolean;
}) {
  const { data: usersData, loading: usersLoading } = useData<{ users: UserDTO[] }>(
    open ? `/api/users?departmentId=${task.department.id}` : null
  );
  // Memoize the fallback so `users` keeps a stable identity and the
  // userById map below is not rebuilt on every render while usersData is null.
  const users = useMemo(() => usersData?.users ?? [], [usersData]);
  const current = task.assignments.filter((a) => a.status !== 'REJECTED');
  const currentIds = current.map((a) => a.user.id);
  const [selected, setSelected] = useState<string[]>([]);
  const [coordinatorId, setCoordinatorId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setSelected(currentIds);
      setCoordinatorId(task.coordinatorId);
      setBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const adds = selected.filter((uid) => !currentIds.includes(uid));

  const save = async () => {
    if (busy) return;
    if (adds.length === 0 && coordinatorId === task.coordinatorId) { onClose(); return; }
    setBusy(true);
    let ok = true;
    if (canManageAssignees && adds.length > 0) {
      ok = await run(() => api.post(`/api/tasks/${task.id}/assignees`, { userIds: adds }), 'Assignees added');
    }
    if (ok && coordinatorId !== task.coordinatorId) {
      ok = await run(() => api.put(`/api/tasks/${task.id}/coordinator`, { coordinatorId }), 'Coordinator updated');
    }
    setBusy(false);
    if (ok) onClose();
  };

  const removeUser = async (userId: string) => {
    if (busy) return;
    setBusy(true);
    const ok = await run(() => api.del(`/api/tasks/${task.id}/assignees/${userId}`), 'Assignee removed');
    setBusy(false);
    if (ok) {
      setSelected((sel) => sel.filter((x) => x !== userId));
      if (coordinatorId === userId) setCoordinatorId(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={busy ? () => undefined : onClose}
      title={canManageAssignees ? 'Manage assignees' : 'Manage coordinator'}
      wide
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={save}>
            Save changes{canManageAssignees && adds.length > 0 ? ` (${adds.length} new)` : ''}
          </Button>
        </>
      }
    >
      <Field
        label={canManageAssignees ? 'Add members' : 'Assignees'}
        hint={canManageAssignees
          ? "Members of the task's department — new picks apply on save"
          : 'Leads can change or abolish the coordinator — star an assignee to designate them, click the star again to clear'}
      >
        {usersLoading ? (
          <div className="muted small">Loading members…</div>
        ) : users.length === 0 ? (
          <div className="muted small">No members found in this department.</div>
        ) : (
          <UserPicker
            users={canManageAssignees ? users : users.filter((u) => currentIds.includes(u.id))}
            selected={selected}
            onChange={setSelected}
            coordinatorId={coordinatorId}
            onCoordinatorChange={setCoordinatorId}
            lockSelection={!canManageAssignees}
          />
        )}
      </Field>

      <div className="section-label">Current assignees</div>
      <div className="assign-list">
        {current.map((a) => (
          <div key={a.id} className="assign-row">
            <div className="assign-user">
              <Avatar name={a.user.name} />
              <div>
                <div className="assign-name">{a.user.name}</div>
                <div className="assign-role">{ROLE_LABEL[a.user.role]}</div>
              </div>
            </div>
            <StatusBadge status={a.status} />
            <div className="assign-actions">
              {a.user.id === task.coordinatorId ? (
                <span className="assign-note" title="Clear the coordinator designation before removing this member">
                  Coordinator — clear designation first
                </span>
              ) : canManageAssignees ? (
                <Button size="sm" variant="ghost" loading={busy} onClick={() => removeUser(a.user.id)} title="Remove from task">
                  <Icons.x /> Remove
                </Button>
              ) : null}
            </div>
          </div>
        ))}
        {current.length === 0 && <div className="muted small">No active assignees — add members above.</div>}
      </div>
      <div className="assign-note" style={{ marginTop: 10 }}>
        {canManageAssignees
          ? 'Designate (or clear) the coordinator with the star in the picker above — the coordinator must be an active assignee.'
          : 'Leads can change or abolish the coordinator — the coordinator must be an active assignee.'}
        {coordinatorId && (
          <> Current selection: <b>{userById.get(coordinatorId)?.name ?? 'unknown'}</b></>
        )}
      </div>
    </Modal>
  );
}

function NewSubtaskModal({ open, onClose, task, tags, onSubmit }: {
  open: boolean; onClose: () => void; task: TaskDetailDTO; tags: Tag[];
  onSubmit: (body: Record<string, unknown>) => Promise<boolean>;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [deadline, setDeadline] = useState('');
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [titleErr, setTitleErr] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTitle(''); setDescription(''); setAssigneeId(''); setDeadline(''); setTagIds([]);
      setBusy(false); setTitleErr(null);
    }
  }, [open]);

  const save = async () => {
    const t = title.trim();
    if (!t) { setTitleErr('Title is required'); return; }
    if (busy) return;
    setBusy(true);
    const body: Record<string, unknown> = { title: t, description: description.trim() };
    if (assigneeId) body.assigneeId = assigneeId;
    if (deadline) body.deadline = new Date(deadline).toISOString();
    if (tagIds.length > 0) body.tagIds = tagIds;
    const ok = await onSubmit(body);
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <Modal open={open} onClose={busy ? () => undefined : onClose} title="New subtask" wide
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!title.trim()} onClick={save}><Icons.plus /> Create subtask</Button>
        </>
      }>
      <Field label="Title" error={titleErr}>
        <Input
          value={title}
          onChange={(e) => { setTitle(e.target.value); if (titleErr) setTitleErr(null); }}
          placeholder="e.g. Implement responsive navigation"
          autoFocus
        />
      </Field>
      <Field label="Description" hint="Optional">
        <Textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Details for the assignee…" />
      </Field>
      <div className="form-row">
        <Field label="Assignee" hint="Active assignees of the parent task only">
          <Select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
            <option value="">Unassigned</option>
            {task.assignees.map((u) => (
              <option key={u.id} value={u.id}>{u.name}</option>
            ))}
          </Select>
        </Field>
        <Field label="Deadline" hint="Optional">
          <Input type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
        </Field>
      </div>
      <Field label="Tags" hint="Optional">
        <TagPicker tags={tags} selected={tagIds} onChange={setTagIds} canCreate />
      </Field>
    </Modal>
  );
}

/* ---------- main page ---------- */

export default function TaskDetail() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const { data, loading, error, refresh } = useData<{ task: TaskDetailDTO }>(id ? `/api/tasks/${id}` : null, [id]);
  const task = data?.task ?? null;

  const [tab, setTab] = useState('overview');
  const { data: tagsData } = useData<{ tags: Tag[] }>(id ? '/api/tags' : null);
  const tags = tagsData?.tags ?? [];

  /* discussion state */
  const [messages, setMessages] = useState<MessageDTO[] | null>(null);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesTried, setMessagesTried] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<MessageDTO | null>(null);
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Request generation for the discussion loader (the useData pattern from
  // hooks.ts): bumped on EVERY loadMessages run AND on navigation to a
  // different task (the [id] reset effect below) — like useData, the bump must
  // also happen when no new request is started, so an in-flight response for
  // the PREVIOUS task can never commit, even if it lands before this task's
  // discussion tab is ever opened. Only the run that owns the current
  // generation may commit state, so a slow response for a superseded query
  // can never resolve late and paint the previous task's private conversation
  // under the new task's title.
  const messagesGen = useRef(0);

  /* modal + inline-action state */
  const [editOpen, setEditOpen] = useState(false);
  const [assigneesOpen, setAssigneesOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [approveOpen, setApproveOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [newSubtaskOpen, setNewSubtaskOpen] = useState(false);
  const [subtaskNote, setSubtaskNote] = useState<SubtaskDTO | null>(null);
  const [subtaskDelete, setSubtaskDelete] = useState<SubtaskDTO | null>(null);
  const [submitBusy, setSubmitBusy] = useState(false);
  const [inlineBusy, setInlineBusy] = useState(false);

  /* reset tab-scoped state when navigating to a different task */
  useEffect(() => {
    setTab('overview');
    setMessages(null);
    setMessagesTried(false);
    setMessagesLoading(false);
    setMessagesError(null);
    setDraft('');
    setReplyTo(null);
    setSending(false);
    setSubtaskNote(null);
    setSubtaskDelete(null);
    // Invalidate any discussion request still in flight for the PREVIOUS task:
    // without this bump it would still own the current generation and could
    // commit its (old task's) messages after the reset above — before this
    // task's discussion tab is opened and a fresh load supersedes it.
    messagesGen.current++;
  }, [id]);

  const loadMessages = useCallback(async () => {
    if (!id) return;
    const gen = ++messagesGen.current;
    // The three setState calls above the await are synchronous and therefore
    // safe unguarded; everything after the await only commits when this run
    // still owns the current generation (see messagesGen above).
    setMessagesTried(true);
    setMessagesLoading(true);
    setMessagesError(null);
    try {
      const d = await api.get<{ messages: MessageDTO[] }>(`/api/tasks/${id}/messages`);
      if (gen === messagesGen.current) {
        setMessages(d.messages);
      }
      api.post(`/api/tasks/${id}/read`).catch(() => undefined); // mark discussion read (fire-and-forget)
    } catch (e) {
      if (gen === messagesGen.current) {
        setMessagesError((e as Error).message || 'Could not load the discussion');
      }
    } finally {
      if (gen === messagesGen.current) setMessagesLoading(false);
    }
  }, [id]);

  useEffect(() => {
    if (tab === 'discussion' && !messagesTried && !messagesLoading) loadMessages();
  }, [tab, messagesTried, messagesLoading, loadMessages]);

  /* realtime: join the task room (tracked for rejoin on reconnect); append
   * live messages id-deduped (the sender's own POST response and the room
   * echo deliver the same id); refresh on task updates; leave on deletion. */
  useEffect(() => {
    if (!id) return;
    joinTaskRoom(id);
    const onMessage = (payload: { message: MessageDTO } | null) => {
      const m = payload?.message;
      if (!m) return;
      setMessages((prev) => (prev && !prev.some((x) => x.id === m.id) ? [...prev, m] : prev));
    };
    const onUpdate = (payload: { taskId?: string } | null) => {
      if (!payload?.taskId || payload.taskId === id) refresh();
    };
    const onDeleted = (payload: { taskId?: string } | null) => {
      // Strict match: only react to a well-formed event naming THIS task — a malformed
      // payload must be ignored, not treated as a deletion (mirrors onUpdate's guard).
      if (payload?.taskId !== id) return;
      // The room membership dies with the unmount below; just tell the user
      // and route them away so no stranded detail view shows stale data.
      toast.push('This task was deleted', 'error');
      navigate('/tasks');
    };
    const socket = getSocket();
    socket.on('task:message:new', onMessage);
    socket.on('task:update', onUpdate);
    socket.on('task:deleted', onDeleted);
    return () => {
      leaveTaskRoom(id);
      socket.off('task:message:new', onMessage);
      socket.off('task:update', onUpdate);
      socket.off('task:deleted', onDeleted);
    };
  }, [id, refresh, toast, navigate]);

  /* keep the chat pinned to the newest message */
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const msgById = useMemo(() => new Map((messages ?? []).map((m) => [m.id, m])), [messages]);

  /* shared action runner: toast + refresh + boolean result */
  const runAction = useCallback(async (fn: () => Promise<unknown>, okMsg: string): Promise<boolean> => {
    try {
      await fn();
      toast.push(okMsg, 'success');
      refresh();
      return true;
    } catch (e) {
      toast.push((e as Error).message || 'Action failed', 'error');
      return false;
    }
  }, [toast, refresh]);

  const guardedAction = useCallback(async (fn: () => Promise<unknown>, okMsg: string) => {
    if (inlineBusy) return;
    setInlineBusy(true);
    await runAction(fn, okMsg);
    setInlineBusy(false);
  }, [inlineBusy, runAction]);

  /* activity (also fetched while CHANGES_REQUESTED so the banner can show the note) */
  const wantActivity = tab === 'activity' || task?.status === 'CHANGES_REQUESTED';
  const { data: activityData, loading: activityLoading } = useData<{ activity: ActivityDTO[] }>(
    wantActivity && id ? `/api/tasks/${id}/activity` : null
  );
  const activity = activityData?.activity ?? [];
  const changeActivity = activity.filter((a) => a.type === 'CHANGES_REQUESTED');
  const latestChangeNote = changeActivity.length > 0 ? changeActivity[changeActivity.length - 1].detail : null;

  const sendMessage = useCallback(async () => {
    const body = draft.trim();
    if (!body || sending || !id) return;
    setSending(true);
    try {
      const d = await api.post<{ message: MessageDTO }>(`/api/tasks/${id}/messages`, {
        body,
        ...(replyTo ? { parentId: replyTo.id } : {}),
      });
      setMessages((prev) => (prev && !prev.some((x) => x.id === d.message.id) ? [...prev, d.message] : prev));
      setDraft('');
      setReplyTo(null);
    } catch (e) {
      toast.push((e as Error).message || 'Could not send message', 'error');
    } finally {
      setSending(false);
    }
  }, [draft, sending, id, replyTo, toast]);

  if (!user || !id) {
    return <div className="page"><LoadingBlock label="Loading task…" /></div>;
  }
  if (loading && !data) {
    return <div className="page"><LoadingBlock label="Loading task…" /></div>;
  }
  if (error && !data) {
    return (
      <div className="page">
        <EmptyState
          icon={<Icons.alert />}
          title="Could not load this task"
          hint={error}
          action={<Link className="btn secondary" to="/tasks">Back to tasks</Link>}
        />
      </div>
    );
  }
  if (!task) {
    return <div className="page"><LoadingBlock label="Loading task…" /></div>;
  }

  /* permissions (cosmetic — the server re-checks every mutation) */
  const me = user;
  const isCreator = task.isCreator || task.createdById === me.id;
  const isCoordinator = task.isCoordinator;
  // Lead/co-lead of the task's department: may delete the task and change/abolish its coordinator.
  const amDeptLead = isDeptLeadOf(me, task.department.id);
  const canDeleteTask = task.isCreator || amDeptLead;
  const canManageCoordinator = task.isCreator || amDeptLead;
  const canManageSubtasks = isCreator || isCoordinator;
  const myAssignment: TaskAssignmentDTO | null = task.myAssignment ?? null;
  const canDiscuss =
    isCreator ||
    isCoordinator ||
    (myAssignment !== null && (myAssignment.status === 'ACTIVE' || myAssignment.status === 'SUBMITTED')) ||
    amDeptLead;

  /* "Submit for review" gating (tasks WITH subtasks; subtask-less tasks auto-submit) */
  const submitReady =
    task.totalSubtasks > 0 &&
    task.acceptedSubtasks === task.totalSubtasks &&
    (task.status === 'IN_PROGRESS' || task.status === 'CHANGES_REQUESTED');
  const submitHint =
    task.totalSubtasks === 0
      ? 'Tasks without subtasks go under review automatically once every member marks their work complete'
      : task.status === 'UNDER_REVIEW'
        ? 'Task is already under review'
        : task.status === 'COMPLETED'
          ? 'Task is completed'
          : task.acceptedSubtasks < task.totalSubtasks
            ? 'All subtasks must be accepted'
            : 'Available once work is in progress';

  const submitForReview = async () => {
    if (submitBusy || !submitReady) return;
    setSubmitBusy(true);
    await runAction(() => api.post(`/api/tasks/${id}/submit`), 'Task submitted for review');
    setSubmitBusy(false);
  };

  const deleteTask = async (): Promise<boolean> => {
    try {
      await api.del(`/api/tasks/${id}`);
      toast.push('Task deleted', 'success');
      navigate('/tasks');
      return true;
    } catch (e) {
      toast.push((e as Error).message || 'Could not delete task', 'error');
      return false;
    }
  };

  const reassign = async (s: SubtaskDTO, userId: string) => {
    if (!userId || userId === s.assignee?.id || inlineBusy) return;
    setInlineBusy(true);
    try {
      await api.patch(`/api/subtasks/${s.id}`, { assigneeId: userId });
      toast.push('Subtask reassigned', 'success');
    } catch (e) {
      toast.push((e as Error).message || 'Could not reassign subtask', 'error');
    } finally {
      setInlineBusy(false);
      refresh(); // always resync the select with server state
    }
  };

  return (
    <div className="page">
      <Link to="/tasks" className="detail-backlink">All tasks</Link>

      {/* ---------- header ---------- */}
      <div className="page-header" style={{ marginBottom: 10 }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="detail-title-row">
            <span className="detail-status"><StatusBadge status={task.status} /></span>
            <h1 className="detail-title">{task.title}</h1>
          </div>
          <div className="detail-meta-row">
            <span className="tag-chip">{task.department.name}</span>
            <span className="mono muted" title={task.id}>#{task.id.slice(0, 6)}</span>
            <span>created by {task.creatorName}</span>
            {task.coordinatorName && (
              <span className="coord-flag"><Icons.star /> Coordinator: {task.coordinatorName}</span>
            )}
            <DeadlineChip iso={task.deadline} />
            {task.project && task.projectId && (
              <Link className="tag-chip" to={`/tasks?projectId=${task.projectId}`}>{task.project.name}</Link>
            )}
            <span className="muted">created {relTime(task.createdAt)} · updated {relTime(task.updatedAt)}</span>
          </div>
        </div>

        <div className="detail-actions">
          {isCreator && task.status === 'UNDER_REVIEW' && (
            <>
              <Button variant="primary" onClick={() => setApproveOpen(true)}><Icons.checkCircle /> Approve</Button>
              <Button onClick={() => setChangesOpen(true)}><Icons.edit /> Request changes</Button>
            </>
          )}

          {isCoordinator && (
            <>
              <Button variant="primary" disabled={!submitReady} loading={submitBusy} onClick={submitForReview} title={submitHint}>
                <Icons.send /> Submit for review
              </Button>
              {!submitReady && <span className="hint-inline">{submitHint}</span>}
            </>
          )}

          {isCreator && (
            <Button onClick={() => setEditOpen(true)}><Icons.edit /> Edit</Button>
          )}

          {canManageCoordinator && (
            <Button
              onClick={() => setAssigneesOpen(true)}
              title={isCreator ? undefined : 'Leads can change or abolish the coordinator'}
            >
              <Icons.users /> {isCreator ? 'Manage assignees' : 'Coordinator'}
            </Button>
          )}

          {canDeleteTask && (
            <Button
              variant="danger-soft"
              onClick={() => setDeleteOpen(true)}
              title={isCreator ? undefined : 'Leads of the department can delete tasks'}
            >
              <Icons.trash /> Delete
            </Button>
          )}
        </div>
      </div>

      {task.status === 'CHANGES_REQUESTED' && (
        <div className="banner amber">
          <span className="banner-icon"><Icons.alert /></span>
          <div>
            <b>Changes requested by creator</b>
            {latestChangeNote && <div className="small" style={{ marginTop: 2 }}>“{latestChangeNote}”</div>}
            <div className="small muted" style={{ marginTop: 2 }}>
              Work resumes in progress — the coordinator reworks and submits again for review.
            </div>
          </div>
        </div>
      )}

      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { key: 'overview', label: 'Overview' },
          { key: 'subtasks', label: 'Subtasks', count: task.subtasks.length },
          { key: 'discussion', label: 'Discussion', count: messages ? messages.length : undefined },
          { key: 'activity', label: 'Activity', count: activity.length },
        ]}
      />

      {/* ---------- Overview ---------- */}
      {tab === 'overview' && (
        <div>
          <div className="section-label">Description</div>
          <div className="detail-desc">{task.description || 'No description provided.'}</div>

          <div className="section-label">Assignments ({task.assignments.length})</div>
          {task.totalSubtasks > 0 && (
            <div className="assign-note" style={{ marginBottom: 8 }}>
              Core members submit their work via subtasks — see the Subtasks tab.
            </div>
          )}
          <div className="assign-list">
            {task.assignments.map((a) => {
              const isMine = a.user.id === me.id;
              return (
                <div key={a.id} className="assign-row">
                  <div className="assign-user">
                    <Avatar name={a.user.name} />
                    <div>
                      <div className="assign-name">
                        {a.user.name}
                        {a.user.id === task.coordinatorId && (
                          <span className="coord-flag" style={{ marginLeft: 6 }}><Icons.star /> Coordinator</span>
                        )}
                      </div>
                      <div className="assign-role">
                        {ROLE_LABEL[a.user.role]}{a.user.department ? ` · ${a.user.department.name}` : ''}
                      </div>
                    </div>
                  </div>
                  <StatusBadge status={a.status} />
                  {a.status === 'REJECTED' && a.rejectionReason && (
                    <div className="rejection-reason">“{a.rejectionReason}” — rejected {a.rejectedAt ? relTime(a.rejectedAt) : ''}</div>
                  )}
                  <div className="assign-actions">
                    {isMine && a.status === 'ACTIVE' && (
                      <>
                        {task.totalSubtasks === 0 && (
                          <Button
                            size="sm"
                            variant="primary"
                            loading={inlineBusy}
                            onClick={() => guardedAction(
                              () => api.post(`/api/tasks/${id}/submit-assignment`),
                              'Your work was submitted for review'
                            )}
                          >
                            <Icons.check /> Mark my work complete
                          </Button>
                        )}
                        {isCoordinator ? (
                          <span className="assign-note">Coordinators cannot reject their own assignment</span>
                        ) : (
                          <Button size="sm" variant="danger-soft" onClick={() => setRejectOpen(true)}>
                            Can't take this task
                          </Button>
                        )}
                      </>
                    )}
                    {isMine && a.status === 'SUBMITTED' && (
                      <span className="assign-note">Submitted — awaiting the creator's review</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ---------- Subtasks ---------- */}
      {tab === 'subtasks' && (
        <div>
          <div className="subtask-summary">
            <ProgressBar
              value={task.acceptedSubtasks}
              max={task.totalSubtasks}
              done={task.totalSubtasks > 0 && task.acceptedSubtasks === task.totalSubtasks}
            />
            <span className="summary-text">
              {task.acceptedSubtasks}/{task.totalSubtasks} accepted
            </span>
            {canManageSubtasks && (
              <Button size="sm" variant="primary" onClick={() => setNewSubtaskOpen(true)}>
                <Icons.plus /> New subtask
              </Button>
            )}
          </div>

          {task.subtasks.length === 0 ? (
            <EmptyState
              icon={<Icons.layers />}
              title="No subtasks yet"
              hint={canManageSubtasks
                ? 'Break the work down into responsibilities for the members.'
                : 'The coordinator or creator can break this task down into subtasks.'}
            />
          ) : (
            <div className="subtask-list">
              {task.subtasks.map((s) => {
                const isMySubtask = s.assignee?.id === me.id;
                const canSubmit = isMySubtask && ['ASSIGNED', 'IN_PROGRESS', 'CHANGES_REQUESTED'].includes(s.status);
                return (
                  <div key={s.id} className="subtask-item">
                    <div className="subtask-item-head">
                      <StatusBadge status={s.status} />
                      <span className="subtask-item-title">{s.title}</span>
                    </div>
                    {s.description && <div className="subtask-desc">{s.description}</div>}
                    <div className="subtask-item-meta">
                      {s.assignee ? (
                        <span className="assignee-chip">
                          <Avatar name={s.assignee.name} size="sm" /> {s.assignee.name}
                          {isMySubtask && <span className="muted">(your subtask)</span>}
                        </span>
                      ) : (
                        <span className="unassigned-warn"><Icons.alert /> Unassigned — pick an assignee</span>
                      )}
                      <DeadlineChip iso={s.deadline} />
                      <TagChips tags={s.tags} />
                    </div>

                    <div className="subtask-item-actions">
                      {canSubmit && (
                        <Button
                          size="sm"
                          variant="primary"
                          loading={inlineBusy}
                          onClick={() => guardedAction(
                            () => api.post(`/api/subtasks/${s.id}/submit`),
                            'Subtask submitted for review'
                          )}
                        >
                          <Icons.check /> Mark complete
                        </Button>
                      )}

                      {canManageSubtasks && s.status === 'SUBMITTED' && (
                        <>
                          <Button
                            size="sm"
                            variant="primary"
                            loading={inlineBusy}
                            onClick={() => guardedAction(
                              () => api.post(`/api/subtasks/${s.id}/accept`),
                              'Subtask accepted'
                            )}
                          >
                            <Icons.checkCircle /> Accept
                          </Button>
                          <Button size="sm" onClick={() => setSubtaskNote(s)}>
                            <Icons.edit /> Request changes
                          </Button>
                        </>
                      )}

                      {canManageSubtasks && (
                        <>
                          <Select
                            value={s.assignee?.id ?? ''}
                            onChange={(e) => reassign(s, e.target.value)}
                            aria-label={`Reassign subtask: ${s.title}`}
                            title="Reassign this subtask"
                          >
                            <option value="">Reassign to…</option>
                            {task.assignees.map((u) => (
                              <option key={u.id} value={u.id}>{u.name}</option>
                            ))}
                          </Select>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setSubtaskDelete(s)}
                            title={`Delete subtask: ${s.title}`}
                          >
                            <Icons.trash />
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ---------- Discussion ---------- */}
      {tab === 'discussion' && (
        <div>
          {!canDiscuss && (
            <div className="banner info">
              <span className="banner-icon"><Icons.message /></span>
              <div>Discussion is visible to task participants only.</div>
            </div>
          )}

          <div className="chat-scroll" ref={scrollRef}>
            {messagesLoading && <LoadingBlock label="Loading discussion…" />}
            {messagesError && !messagesLoading && (
              <div className="chat-restricted">
                {canDiscuss ? 'Could not load the discussion.' : 'You do not have access to read this discussion.'}
                <div style={{ marginTop: 10 }}>
                  <Button size="sm" onClick={loadMessages}>Retry</Button>
                </div>
              </div>
            )}
            {messages && messages.length === 0 && !messagesLoading && !messagesError && (
              <EmptyState icon={<Icons.message />} title="No messages yet" hint="Start the conversation with your team." />
            )}
            {messages && messages.map((m) => {
              const own = m.author.id === me.id;
              const parent = m.parentId ? msgById.get(m.parentId) : undefined;
              return (
                <div key={m.id} className={`chat-msg ${own ? 'own' : ''}`}>
                  <Avatar name={m.author.name} />
                  <div className="bubble-wrap">
                    <div className="chat-head">
                      <span className="author">{m.author.name}</span>
                      <span className="time">{relTime(m.createdAt)}</span>
                      {canDiscuss && (
                        <button type="button" className="reply-btn" title="Reply to this message" onClick={() => setReplyTo(m)}>
                          <Icons.reply />
                        </button>
                      )}
                    </div>
                    {parent && (
                      <div className="reply-ref">{parent.author.name}: {snippet(parent.body)}</div>
                    )}
                    <div className="bubble">{m.body}</div>
                  </div>
                </div>
              );
            })}
          </div>

          {canDiscuss && (
            <>
              {replyTo && (
                <div className="reply-bar">
                  <Icons.reply />
                  <span>Replying to <b>{replyTo.author.name}</b></span>
                  <button type="button" className="reply-bar-cancel" onClick={() => setReplyTo(null)} aria-label="Cancel reply">
                    <Icons.x />
                  </button>
                </div>
              )}
              <div className="chat-input-row">
                <Textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      sendMessage();
                    }
                  }}
                  placeholder={replyTo
                    ? `Reply to ${replyTo.author.name}… (Enter to send, Shift+Enter for a new line)`
                    : 'Write a message… (Enter to send, Shift+Enter for a new line)'}
                />
                <Button variant="primary" loading={sending} disabled={!draft.trim()} onClick={sendMessage}>
                  <Icons.send /> Send
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {/* ---------- Activity ---------- */}
      {tab === 'activity' && (
        <div>
          {activityLoading && !activityData ? (
            <LoadingBlock label="Loading activity…" />
          ) : activity.length === 0 ? (
            <EmptyState icon={<Icons.activity />} title="No activity yet" hint="Actions on this task will be logged here." />
          ) : (
            <div className="activity-list">
              {activity.map((a) => (
                <div key={a.id} className="activity-row">
                  <div className="activity-icon">{activityIcon(a.type)}</div>
                  <div>
                    <div className="activity-detail">{a.detail ?? a.type}</div>
                    <div className="activity-meta">{a.actorName ?? 'System'} · {relTime(a.createdAt)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ---------- modals ---------- */}

      <EditTaskModal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        task={task}
        tags={tags}
        onSubmit={(patch) => runAction(() => api.patch(`/api/tasks/${id}`, patch), 'Task updated')}
      />

      <AssigneesModal
        open={assigneesOpen}
        onClose={() => setAssigneesOpen(false)}
        task={task}
        run={runAction}
        canManageAssignees={isCreator}
      />

      <ConfirmModal
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title="Delete task"
        message={<>This permanently deletes the task, its subtasks and discussion. There is no undo.</>}
        confirmLabel="Delete task"
        danger
        onSubmit={deleteTask}
      />

      <ConfirmModal
        open={approveOpen}
        onClose={() => setApproveOpen(false)}
        title="Approve task"
        message={<>Approving marks this task as <b>Completed</b> and notifies all participants.</>}
        confirmLabel="Approve and complete"
        onSubmit={() => runAction(() => api.post(`/api/tasks/${id}/approve`), 'Task approved and completed')}
      />

      <NoteModal
        open={changesOpen}
        onClose={() => setChangesOpen(false)}
        title="Request changes"
        label="What needs to be reworked?"
        placeholder="e.g. The header layout needs more spacing before launch…"
        confirmLabel="Request changes"
        onSubmit={(note) => runAction(() => api.post(`/api/tasks/${id}/request-changes`, { note }), 'Changes requested — participants notified')}
      />

      <NoteModal
        open={rejectOpen}
        onClose={() => setRejectOpen(false)}
        title="Can't take this task"
        label="Reason (required)"
        hint="Minimum 3 characters — your subtasks become unassigned; the creator and coordinator are notified."
        placeholder="e.g. Overloaded this week with exams…"
        confirmLabel="Reject assignment"
        onSubmit={(reason) => runAction(() => api.post(`/api/tasks/${id}/reject`, { reason }), 'Assignment rejected')}
      />

      <NewSubtaskModal
        open={newSubtaskOpen}
        onClose={() => setNewSubtaskOpen(false)}
        task={task}
        tags={tags}
        onSubmit={(body) => runAction(() => api.post(`/api/tasks/${id}/subtasks`, body), 'Subtask created')}
      />

      <NoteModal
        open={!!subtaskNote}
        onClose={() => setSubtaskNote(null)}
        title="Request changes on subtask"
        label={`What should be reworked in “${subtaskNote?.title ?? ''}”?`}
        placeholder="e.g. Use the shared button component instead…"
        confirmLabel="Request changes"
        onSubmit={(note) => subtaskNote
          ? runAction(() => api.post(`/api/subtasks/${subtaskNote.id}/request-changes`, { note }), 'Changes requested on subtask')
          : Promise.resolve(false)}
      />

      <ConfirmModal
        open={!!subtaskDelete}
        onClose={() => setSubtaskDelete(null)}
        title="Delete subtask"
        message={<>Permanently delete <b>“{subtaskDelete?.title}”</b>? This cannot be undone.</>}
        confirmLabel="Delete subtask"
        danger
        onSubmit={() => subtaskDelete
          ? runAction(() => api.del(`/api/subtasks/${subtaskDelete.id}`), 'Subtask deleted')
          : Promise.resolve(false)}
      />
    </div>
  );
}
