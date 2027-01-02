import { Component, Suspense, lazy, useState, type ReactNode } from 'react';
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

// Error boundary for the lazy boot chunk: a failed chunk fetch (mid-deploy
// asset-hash skew, offline first load) would otherwise unmount the whole tree
// to a blank page — a failure mode the static import never had. The splash is
// cosmetic, so on failure we skip it and fall through to the app itself.
// It must sit ABOVE the Suspense: lazy-load errors propagate past the Suspense
// boundary to the closest error boundary outside it.
class BootBoundary extends Component<{ onSkip: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    console.error('[boot] boot screen failed to load — skipping the animation', err);
    this.props.onSkip();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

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
    <BootBoundary onSkip={() => setBooted(true)}>
      <Suspense fallback={null}>
        <BootScreen onComplete={() => setBooted(true)} />
      </Suspense>
    </BootBoundary>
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
