import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { getSocket } from '../socket';
import { useData, useInterval } from '../hooks';
import {
  ActivityDTO,
  DashboardDTO,
  LeadershipDashboardDTO,
  MemberDashboardDTO,
  ROLE_LABEL,
  STATUS_LABEL,
  TaskCardDTO,
} from '../types';
import { Card, StatCard } from '../components/Card';
import TaskCard, { DeadlineChip } from '../components/TaskCard';
import { Badge, StatusBadge } from '../components/Badge';
import { LoadingBlock } from '../components/Spinner';
import Button from '../components/Button';
import EmptyState from '../components/EmptyState';
import PageHeader from '../components/PageHeader';
import { Icons } from '../components/icons';
import ProgressBar from '../components/ProgressBar';
import { deadlineMeta, relTime } from '../utils';
import '../styles/pages-core.css';

function ErrorBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="error-banner" role="alert">
      <Icons.alert />
      <span className="error-text">{message}</span>
      <Button size="sm" variant="secondary" onClick={onRetry}>Retry</Button>
    </div>
  );
}

function SectionTitle({ label, hint }: { label: string; hint?: string }) {
  return (
    <div>
      <div className="card-title">{label}</div>
      {hint && <div className="section-hint">{hint}</div>}
    </div>
  );
}

function ActivityIcon({ type }: { type: string }) {
  const t = type.toLowerCase();
  let icon = <Icons.activity />;
  if (t.includes('reject')) icon = <Icons.alert />;
  else if (t.includes('approv') || t.includes('accept') || t.includes('complet')) icon = <Icons.checkCircle />;
  else if (t.includes('submit')) icon = <Icons.send />;
  else if (t.includes('chang')) icon = <Icons.edit />;
  else if (t.includes('assign')) icon = <Icons.user />;
  else if (t.includes('message') || t.includes('comment') || t.includes('mention')) icon = <Icons.message />;
  return <span className="activity-icon">{icon}</span>;
}

function DeadlineRows({ tasks }: { tasks: TaskCardDTO[] }) {
  if (tasks.length === 0) {
    return (
      <EmptyState
        icon={<Icons.calendar />}
        title="No upcoming deadlines"
        hint="Nothing is due in the near future."
      />
    );
  }
  const sorted = [...tasks].sort((a, b) => (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999'));
  return (
    <div>
      {sorted.map((t) => {
        const meta = deadlineMeta(t.deadline);
        return (
          <div key={t.id} className={`deadline-row ${meta?.overdue ? 'overdue' : ''}`}>
            <div className="dr-left">
              <Link to={`/tasks/${t.id}`} className="dr-title">{t.title}</Link>
              <div className="dr-sub">{t.department.name} · {STATUS_LABEL[t.status]}</div>
            </div>
            {t.deadline && <DeadlineChip iso={t.deadline} />}
          </div>
        );
      })}
    </div>
  );
}

function ActivityRows({ activity }: { activity: ActivityDTO[] }) {
  if (activity.length === 0) {
    return (
      <EmptyState
        icon={<Icons.activity />}
        title="No recent activity"
        hint="Activity on tasks in your scope will appear here."
      />
    );
  }
  return (
    <div>
      {activity.map((a) => (
        <div key={a.id} className="activity-row">
          <ActivityIcon type={a.type} />
          <div className="activity-text">
            <div>
              {a.actorName && <span className="activity-actor">{a.actorName} — </span>}
              {a.detail ?? <span className="muted">(no detail)</span>}
            </div>
            <div className="activity-meta">{relTime(a.createdAt)}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

function DeptProgressRows({ rows }: { rows: LeadershipDashboardDTO['departmentProgress'] }) {
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<Icons.grid />}
        title="No departments to show"
        hint="Departments with tasks will appear here."
      />
    );
  }
  return (
    <div>
      {rows.map((r) => (
        <div key={r.department.id} className="dept-progress-row">
          <div className="dp-head">
            <span className="dp-name">{r.department.name}</span>
            <span className="dp-counts">
              {r.completed}/{r.total} completed
              {r.overdue > 0 && <span className="dp-overdue"> · {r.overdue} overdue</span>}
            </span>
          </div>
          <ProgressBar value={r.completed} max={r.total} done={r.total > 0 && r.completed === r.total} />
        </div>
      ))}
    </div>
  );
}

function ReviewItem({ task }: { task: TaskCardDTO }) {
  return (
    <div className="item-row">
      <TaskCard task={task} />
      <Link to={`/tasks/${task.id}`} className="btn primary sm">Review →</Link>
    </div>
  );
}

function InHandRow({ st }: { st: MemberDashboardDTO['inHand'][number] }) {
  return (
    <div className="inhand-row">
      <div className="ih-main">
        <div className="ih-title">
          {st.title}
          <StatusBadge status={st.status} />
        </div>
        <div className="ih-meta">
          <span>in <Link to={`/tasks/${st.taskId}`}>{st.taskTitle}</Link></span>
          {st.deadline && <DeadlineChip iso={st.deadline} />}
        </div>
      </div>
      <Link to={`/tasks/${st.taskId}`} className="link-btn ih-open">Open task →</Link>
    </div>
  );
}

function LeadershipDashboardView({ d }: { d: LeadershipDashboardDTO }) {
  const s = d.stats;
  const completionPct = s.total > 0 ? Math.round((s.completed / s.total) * 100) : 0;
  const scopeHint = d.kind === 'management' ? 'across the club' : 'in your department';
  return (
    <>
      <div className="dash-stats">
        <div className="grid cols-4">
          <StatCard label="Total Tasks" value={s.total} hint={scopeHint} />
          <StatCard label="Completed" value={s.completed} tone="success" hint={`${completionPct}% of all tasks`} />
          <StatCard label="In Progress" value={s.inProgress} tone="primary" hint="actively being worked on" />
          <StatCard label="Under Review" value={s.underReview} tone="warning" hint="awaiting approval" />
        </div>
        <div className="grid cols-4">
          <StatCard label="Overdue" value={s.overdue} tone="danger" hint="past their deadline" />
          <StatCard label="Pending Approvals" value={s.pendingApproval} tone="primary" hint="submitted for your review" />
          <StatCard label="Changes Requested" value={s.changesRequested} hint="sent back for rework" />
          <StatCard label="Rejected Assignments" value={s.rejectedAssignments} hint="members declined these" />
        </div>
      </div>

      <div className="dash-grid">
        <div className="list-stack">
          <Card
            title={<SectionTitle label="Pending approvals" hint="Tasks you assigned that were submitted for review." />}
            actions={d.pendingApprovals.length > 0 ? <Badge tone="indigo">{d.pendingApprovals.length}</Badge> : undefined}
          >
            {d.pendingApprovals.length === 0 ? (
              <EmptyState
                icon={<Icons.checkCircle />}
                title="Nothing awaiting your approval"
                hint="Tasks will appear here once submitted for review."
              />
            ) : (
              <div className="list-stack">
                {d.pendingApprovals.map((t) => <ReviewItem key={t.id} task={t} />)}
              </div>
            )}
          </Card>
          <Card title={<SectionTitle label="Upcoming deadlines" hint="Nearest first; overdue items in red." />}>
            <DeadlineRows tasks={d.upcomingDeadlines} />
          </Card>
        </div>
        <div className="list-stack">
          <Card
            title={<SectionTitle label="Department progress" hint={d.kind === 'management' ? 'Completed vs total tasks per department.' : 'Your department at a glance.'} />}
          >
            <DeptProgressRows rows={d.departmentProgress} />
          </Card>
          <Card title={<SectionTitle label="Recent activity" hint="Latest events in your scope." />}>
            <ActivityRows activity={d.recentActivity} />
          </Card>
        </div>
      </div>

      {d.rejections.length > 0 && (
        <Card
          className="dash-rejections"
          title={<SectionTitle label="Rejections needing attention" hint="Members rejected these assignments — follow up or reassign." />}
          actions={<Badge tone="red">{d.rejections.length}</Badge>}
        >
          <div className="list-stack">
            {d.rejections.map((t) => (
              <div key={t.id} style={{ borderLeft: '3px solid var(--danger)', borderRadius: '8px 0 0 8px' }}>
                <TaskCard task={t} />
              </div>
            ))}
          </div>
        </Card>
      )}
    </>
  );
}

function MemberDashboardView({ d }: { d: MemberDashboardDTO }) {
  return (
    <div className="dash-grid">
      <div className="list-stack">
        <Card title={<SectionTitle label="My Tasks" hint="Parent tasks assigned to you by your leads." />}>
          {d.assignedTasks.length === 0 ? (
            <EmptyState
              icon={<Icons.list />}
              title="No tasks assigned to you right now."
              hint="Your leads will assign parent tasks here."
            />
          ) : (
            <div className="list-stack">
              {d.assignedTasks.map((t) => <TaskCard key={t.id} task={t} />)}
            </div>
          )}
        </Card>
        <Card title={<SectionTitle label="Upcoming Deadlines" hint="Deadlines on the tasks assigned to you." />}>
          <DeadlineRows tasks={d.upcomingDeadlines} />
        </Card>
      </div>
      <div className="list-stack">
        <Card title={<SectionTitle label="Work in Hand" hint="Your individual subtask responsibilities inside those parent tasks." />}>
          {d.inHand.length === 0 ? (
            <EmptyState
              icon={<Icons.layers />}
              title="You have no outstanding subtasks."
              hint="Subtasks assigned to you within your tasks will appear here."
            />
          ) : (
            <div>{d.inHand.map((st) => <InHandRow key={st.id} st={st} />)}</div>
          )}
        </Card>
        <Card title={<SectionTitle label="Completed" hint="Tasks approved by your leads." />}>
          {d.completedTasks.length === 0 ? (
            <EmptyState
              icon={<Icons.checkCircle />}
              title="Nothing completed yet"
              hint="Approved tasks will be listed here."
            />
          ) : (
            <div>
              {d.completedTasks.map((t) => (
                <div key={t.id} className="compact-row">
                  <span className="done-icon"><Icons.checkCircle /></span>
                  <Link to={`/tasks/${t.id}`} className="cr-title">{t.title}</Link>
                  <span className="cr-time">approved {relTime(t.updatedAt)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const { data, error, loading, refresh } = useData<DashboardDTO>('/api/dashboard');

  useEffect(() => {
    const socket = getSocket();
    const handler = () => refresh();
    socket.on('notification:new', handler);
    return () => { socket.off('notification:new', handler); };
  }, [refresh]);

  useInterval(refresh, 60000);

  if (loading && !data) {
    return (
      <div className="page">
        <LoadingBlock label="Loading your dashboard…" />
      </div>
    );
  }

  const firstName = (user?.name ?? '').trim().split(/\s+/)[0] || 'there';
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  const scope = data && data.kind !== 'member'
    ? (typeof data.scope === 'object' ? data.scope.department.name : 'Club-wide')
    : null;
  const parts: string[] = [];
  if (user) {
    parts.push(ROLE_LABEL[user.role]);
    if (user.department?.name) parts.push(user.department.name);
    if (scope && scope !== user.department?.name) parts.push(scope);
  }
  const subtitle = parts.join(' · ');

  return (
    <div className="page">
      {error && <ErrorBanner message={`Couldn't load the dashboard. ${error}`} onRetry={refresh} />}
      {data ? (
        <>
          <PageHeader title={`${greeting}, ${firstName}`} subtitle={subtitle} />
          {data.kind === 'member' ? <MemberDashboardView d={data} /> : <LeadershipDashboardView d={data} />}
        </>
      ) : (
        !error && (
          <EmptyState
            icon={<Icons.home />}
            title="Dashboard unavailable"
            hint="Your dashboard could not be loaded."
          />
        )
      )}
    </div>
  );
}
