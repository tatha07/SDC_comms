import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { NotificationDTO, asNotificationDTO } from '../types';
import { Icons } from './icons';
import { relTime } from '../utils';
import { getSocket } from '../socket';
import { useAuth } from '../auth';

export default function NotificationBell() {
  const [notifications, setNotifications] = useState<NotificationDTO[]>([]);
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const { user } = useAuth();
  const wrapRef = useRef<HTMLDivElement>(null);
  // Fetch generation: only the latest in-flight list load may commit state, so
  // a slower earlier response (initial load vs. socket-triggered vs. poll)
  // can never resolve late and clobber newer data or read/unread state.
  const fetchGen = useRef(0);

  const load = useCallback(() => {
    const gen = ++fetchGen.current;
    api.get<{ notifications: NotificationDTO[] }>('/api/notifications')
      .then((d) => {
        if (fetchGen.current !== gen) return;
        // Replace with the fresh server list, deduped by id defensively.
        setNotifications(d.notifications.filter((n, i, arr) => arr.findIndex((x) => x.id === n.id) === i));
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!user) return;
    load();
    const socket = getSocket();
    const handler = (payload: unknown) => {
      // Show the new notification immediately (deduped by id — events can be
      // re-delivered after reconnects), then reconcile with a full refetch.
      const n = asNotificationDTO(payload);
      if (n) {
        setNotifications((prev) => (prev.some((x) => x.id === n.id)
          ? prev
          : [n, ...prev]));
      }
      load();
    };
    socket.on('notification:new', handler);
    const poll = setInterval(handler, 30000);
    return () => { socket.off('notification:new', handler); clearInterval(poll); };
  }, [user, load]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const unread = notifications.filter((n) => !n.read).length;

  const openItem = async (n: NotificationDTO) => {
    setOpen(false);
    if (!n.read) {
      try { await api.post(`/api/notifications/${n.id}/read`); } catch { /* ignore */ }
    }
    if (n.taskId) navigate(`/tasks/${n.taskId}`);
    else if (n.announcementId) navigate('/announcements');
    else navigate('/notifications');
  };

  const markAll = async () => {
    try {
      await api.post('/api/notifications/read-all');
      // Invalidate any in-flight list load so a fetch that started BEFORE the
      // server recorded the read-state cannot land afterwards and resurrect
      // unread dots (stale read/unread state), then apply the local truth.
      fetchGen.current += 1;
      setNotifications((list) => list.map((n) => ({ ...n, read: true })));
    } catch { /* ignore */ }
  };

  return (
    <div className="bell-wrap" ref={wrapRef}>
      <button className="bell-btn" onClick={() => setOpen((o) => !o)} aria-label="Notifications">
        <Icons.bell />
        {unread > 0 && <span className="bell-dot">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="notif-dropdown">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 16px' }}>
            <strong style={{ fontSize: 13 }}>Notifications</strong>
            {unread > 0 && (
              <button className="btn sm ghost" onClick={markAll} type="button">Mark all read</button>
            )}
          </div>
          {notifications.length === 0 && <div className="picker-empty">You're all caught up.</div>}
          {notifications.slice(0, 10).map((n) => (
            <div key={n.id} className={`notif-row ${n.read ? '' : 'unread'}`} onClick={() => openItem(n)}>
              <div className="notif-title">{n.title}</div>
              {n.body && <div className="notif-body">{n.body}</div>}
              <div className="notif-time">{relTime(n.createdAt)}</div>
            </div>
          ))}
          <div
            style={{ padding: '10px 16px', textAlign: 'center', borderTop: '1px solid var(--border)', cursor: 'pointer' }}
            onClick={() => { setOpen(false); navigate('/notifications'); }}
          >
            <a href="/notifications" onClick={(e) => e.preventDefault()} style={{ fontSize: 12.5 }}>View all notifications</a>
          </div>
        </div>
      )}
    </div>
  );
}
