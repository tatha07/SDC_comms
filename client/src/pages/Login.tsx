import { FormEvent, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../auth';
import Button from '../components/Button';
import { Input, Field } from '../components/Field';
import { Icons } from '../components/icons';
import { closeSocket } from '../socket';
import ThemeToggle from '../components/ThemeToggle';

const DEMO_ACCOUNTS = [
  { email: 'tech.lead@sdc.dev', label: 'Tech Lead', desc: 'runs the Technical department' },
  { email: 'tech.colead@sdc.dev', label: 'Tech Co-Lead', desc: 'same powers as the lead' },
  { email: 'arjun@sdc.dev', label: 'Arjun (Core Member)', desc: 'assignee + task coordinator' },
  { email: 'design.lead@sdc.dev', label: 'Design Lead', desc: 'another department' },
];

export default function Login() {
  const { user, loading, login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // An authenticated user never needs to see the login screen.
  if (!loading && user) return <Navigate to="/" replace />;

  const submit = async (e: FormEvent, creds?: { email: string; password: string }) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      closeSocket();
      await login(creds?.email ?? email, creds?.password ?? password);
    } catch (err) {
      setError((err as Error).message || 'Login failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-theme"><ThemeToggle /></div>
        <div className="brand" style={{ marginBottom: 24 }}>
          <div className="brand-mark" style={{ width: 40, height: 40, fontSize: 18, borderRadius: 10 }}>S</div>
          <div>
            <div className="brand-name" style={{ fontSize: 17 }}>SDC Workspace</div>
            <div className="brand-sub">SOFTWARE DEVELOPMENT CLUB — V1</div>
          </div>
        </div>

        <form onSubmit={submit}>
          <Field label="Email">
            <Input type="email" placeholder="you@sdc.dev" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </Field>
          <Field label="Password">
            <Input type="password" placeholder="••••••••" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </Field>
          {error && <div className="field" style={{ color: 'var(--danger)', fontSize: 12.5, fontWeight: 500 }}>{error}</div>}
          <Button variant="primary" block type="submit" loading={busy} style={{ marginTop: 8 }}>Log in</Button>
        </form>

        {/* Dev-only quick-select (DECISIONS.md #2): seeded demo credentials must never
            ship in production bundles — vite replaces import.meta.env.DEV with `false`
            during `vite build`, so this block is tree-shaken out of dist entirely. */}
        {import.meta.env.DEV && (
          <div className="demo-accounts">
            <div className="demo-title">Demo accounts (seeded database — dev only)</div>
            {DEMO_ACCOUNTS.map((a) => (
              <button key={a.email} className="demo-account-btn" disabled={busy}
                onClick={(e) => submit(e, { email: a.email, password: 'password123' })}>
                <Icons.user />
                <span>
                  <div style={{ fontWeight: 600 }}>{a.label}</div>
                  <div className="muted small">{a.email} · {a.desc}</div>
                </span>
                <span className="demo-role">password123</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
