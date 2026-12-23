import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import EmptyState from '../components/EmptyState';
import { LoadingBlock } from '../components/Spinner';
import { Icons } from '../components/icons';
import { useToast } from '../components/Toast';
import { api } from '../api';
import { getSocket } from '../socket';
import { useData } from '../hooks';
import { NotificationDTO, asNotificationDTO } from '../types';
import { relTime } from '../utils';
import '../styles/pages-core.css';

type FeedFilter = 'all' | 'unread';

const NOTIF_ICONS: Record<string, { icon: keyof typeof Icons; tone: string }> = {
  TASK_ASSIGNED: { icon: 'inbox', tone: 'primary' },
  ASSIGNMENT_REJECTED: { icon: 'alert', tone: 'danger' },
  SUBTASK_SUBMITTED: { icon: 'check', tone: 'success' },
  SUBTASK_CHANGES_REQUESTED: { icon: 'edit', tone: 'warning' },
  TASK_SUBMITTED_FOR_REVIEW: { icon: 'send', tone: 'warning' },
  TASK_APPROVED: { icon: 'checkCircle', tone: 'success' },
  TASK_CHANGES_REQUESTED: { icon: 'edit', tone: 'warning' },
  DISCUSSION_MESSAGE: { icon: 'message', tone: 'neutral' },
  MENTION: { icon: 'user', tone: 'primary' },
  DEADLINE_APPROACHING: { icon: 'clock', tone: 'danger' },
  ANNOUNCEMENT_PUBLISHED: { icon: 'flag', tone: 'primary' },
};

const TYPE_LABELS: Record<string, string> = {
  TASK_ASSIGNED: 'Task assigned',
  ASSIGNMENT_REJECTED: 'Assignment rejected',
  SUBTASK_SUBMITTED: 'Subtask submitted',
  SUBTASK_CHANGES_REQUESTED: 'Subtask changes requested',
  TASK_SUBMITTED_FOR_REVIEW: 'Submitted for review',
  TASK_APPROVED: 'Task approved',
  TASK_CHANGES_REQUESTED: 'Changes requested',
  DISCUSSION_MESSAGE: 'Discussion',
  MENTION: 'Mention',
  DEADLINE_APPROACHING: 'Deadline approaching',
  ANNOUNCEMENT_PUBLISHED: 'Announcement',
};

function NotifIcon({ type }: { type: string }) {
  const info = NOTIF_ICONS[type] ?? { icon: 'bell' as keyof typeof Icons, tone: 'neutral' };
  const Icon = Icons[info.icon];
  return <span className={`notif-icon tone-${info.tone}`}><Icon /></span>;
}

export default function Notifications() {
  const { data, error, loading, refresh, setData } = useData<{ notifications: NotificationDTO[] }>('/api/notifications');
  const [filter, setFilter] = useState<FeedFilter>('all');
  const { push } = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    const socket = getSocket();
    const handler = (payload: unknown) => {
      // Surface the new notification instantly, deduped by id (the same event
      // can be re-delivered, and the refetch below replaces the merged list
      // with authoritative server state).
      const n = asNotificationDTO(payload);
      if (n) {
        setData((prev) => {
          if (!prev || prev.notifications.some((x) => x.id === n.id)) return prev;
          return { notifications: [n, ...prev.notifications] };
        });
      }
      refresh();
    };
    socket.on('notification:new', handler);
    return () => { socket.off('notification:new', handler); };
  }, [refresh, setData]);

  const all = data?.notifications ?? [];
  const unread = all.filter((n) => !n.read);
  const visible = filter === 'unread' ? unread : all;

  const markAll = async () => {
    try {
      await api.post('/api/notifications/read-all');
      refresh();
    } catch (err) {
      push((err as Error).message || 'Failed to mark notifications as read', 'error');
    }
  };

  const open = async (n: NotificationDTO) => {
    if (!n.read) {
      try { await api.post(`/api/notifications/${n.id}/read`); } catch { /* navigation still proceeds */ }
    }
    if (n.taskId) navigate(`/tasks/${n.taskId}`);
    else if (n.announcementId) navigate('/announcements');
    else refresh();
  };

  return (
    <div className="page">
      <PageHeader
        title="Notifications"
        subtitle="Everything that needs your attention."
        actions={unread.length > 0 ? (
          <Button size="sm" variant="secondary" icon={<Icons.check />} onClick={markAll}>Mark all as read</Button>
        ) : undefined}
      />

      {error && (
        <div className="error-banner" role="alert">
          <Icons.alert />
          <span className="error-text">Couldn't load notifications. {error}</span>
          <Button size="sm" variant="secondary" onClick={refresh}>Retry</Button>
        </div>
      )}

      {loading && !data ? (
        <LoadingBlock label="Loading notifications…" />
      ) : (
        <div className="card flush-card">
          <div className="notif-toolbar">
            <div className="chip-row">
              <button type="button" className={`chip ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}>
                All <span className="chip-count">{all.length}</span>
              </button>
              <button type="button" className={`chip ${filter === 'unread' ? 'active' : ''}`} onClick={() => setFilter('unread')}>
                Unread <span className="chip-count">{unread.length}</span>
              </button>
            </div>
          </div>

          {visible.length === 0 ? (
            <EmptyState
              icon={<Icons.checkCircle />}
              title="You're all caught up"
              hint={filter === 'unread' ? 'No unread notifications.' : 'New notifications will show up here.'}
            />
          ) : (
            visible.map((n) => (
              <div
                key={n.id}
                className={`notif-page-row ${n.read ? '' : 'unread'}`}
                role="button"
                tabIndex={0}
                onClick={() => open(n)}
                onKeyDown={(e) => { if (e.key === 'Enter') open(n); }}
              >
                <NotifIcon type={n.type} />
                <div className="notif-main">
                  <div className="notif-title-row">
                    <span className="t">{n.title}</span>
                    {!n.read && <span className="unread-dot" aria-label="Unread" />}
                  </div>
                  {n.body && <div className="notif-body">{n.body}</div>}
                  <div className="notif-time">{relTime(n.createdAt)} · {TYPE_LABELS[n.type] ?? n.type}</div>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
