import { Suspense, lazy, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth';
import Layout from './components/Layout';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Tasks from './pages/Tasks';
import TaskCreate from './pages/TaskCreate';
import TaskDetail from './pages/TaskDetail';
import Departments from './pages/Departments';
import DepartmentDetail from './pages/DepartmentDetail';
import Announcements from './pages/Announcements';
import Notifications from './pages/Notifications';
import Projects from './pages/Projects';
import NotFound from './pages/NotFound';

// BootScreen statically pulls in `motion` (via itself and PixelGlyph) — the
// heaviest client runtime dep — for a once-per-reload, skippable ~3.6s splash.
// Lazy-loading it keeps motion out of the main bundle every user downloads
// and parses on every page load; the chunk loads async in parallel with the
// /auth/me session fetch and only for the boot screen.
const BootScreen = lazy(() => import('./components/boot/BootScreen'));

function Protected() {
  const { user, loading } = useAuth();
  if (loading) return <div className="page-center"><div className="spinner" /></div>;
  if (!user) return <Navigate to="/login" replace />;
  return <Layout />;
}

export default function App() {
  // Club boot animation gate: plays once (~3.6s) on first load, skippable.
  // The AuthProvider lives in main.tsx OUTSIDE App, so the /auth/me session
  // fetch already runs in the background while the boot screen is up — the
  // lazy BootScreen chunk rides along in that same window (see above).
  const [booted, setBooted] = useState(false);
  if (!booted) return (
    <Suspense fallback={null}>
      <BootScreen onComplete={() => setBooted(true)} />
    </Suspense>
  );

  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<Protected />}>
        <Route index path="/" element={<Dashboard />} />
        <Route path="/tasks" element={<Tasks />} />
        <Route path="/tasks/new" element={<TaskCreate />} />
        <Route path="/tasks/:id" element={<TaskDetail />} />
        <Route path="/departments" element={<Departments />} />
        <Route path="/departments/:slug" element={<DepartmentDetail />} />
        <Route path="/announcements" element={<Announcements />} />
        <Route path="/notifications" element={<Notifications />} />
        <Route path="/projects" element={<Projects />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
