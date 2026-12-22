import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { Avatar } from './Avatar';
import NotificationBell from './NotificationBell';
import { Icons } from './icons';
import ThemeToggle from './ThemeToggle';
import { isLeadershipRole } from '../types';
import { ROLE_LABEL } from '../types';

export default function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  if (!user) return null;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">S</div>
          <div>
            <div className="brand-name">SDC Workspace</div>
            <div className="brand-sub">SOFTWARE DEVELOPMENT CLUB — V1</div>
          </div>
        </div>

        {isLeadershipRole(user.role) && (
          <button className="btn primary" onClick={() => navigate('/tasks/new')} style={{ margin: '2px 4px 8px' }}>
            <Icons.plus /> New Task
          </button>
        )}

        <div className="nav-section">
          <div className="nav-label">Workspace</div>
          <NavLink to="/" end className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
            <span className="nav-icon"><Icons.home /></span> Home
          </NavLink>
          <NavLink to="/tasks" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
            <span className="nav-icon"><Icons.list /></span> Tasks
          </NavLink>
          <NavLink to="/departments" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
            <span className="nav-icon"><Icons.grid /></span> Departments
          </NavLink>
          <NavLink to="/projects" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
            <span className="nav-icon"><Icons.folder /></span> Projects
          </NavLink>
        </div>

        <div className="nav-section">
          <div className="nav-label">Community</div>
          <NavLink to="/announcements" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
            <span className="nav-icon"><Icons.flag /></span> Announcements
          </NavLink>
        </div>

        <div className="sidebar-footer">
          <NotificationBell />
          <div className="theme-row">
            <span className="theme-row-label">Theme</span>
            <ThemeToggle />
          </div>
          <div className="user-chip">
            <Avatar name={user.name} />
            <div className="meta">
              <div className="name">{user.name}</div>
              <div className="role">{ROLE_LABEL[user.role]} · {user.department?.name ?? '—'}</div>
            </div>
            <button className="modal-close" title="Log out" onClick={() => logout()}><Icons.logout /></button>
          </div>
          <div className="version-chip">V1.0</div>
        </div>
      </aside>

      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}
