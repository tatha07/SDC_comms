import { ReactNode } from 'react';

export function Card({ title, actions, children, className, onClick }: {
  title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; onClick?: () => void;
}) {
  return (
    <div className={`card ${onClick ? 'clickable' : ''} ${className ?? ''}`} onClick={onClick}>
      {title && (
        <div className="card-head">
          <div className="card-title">{title}</div>
          {actions}
        </div>
      )}
      <div className="card-body">{children}</div>
    </div>
  );
}

export function StatCard({ label, value, hint, tone }: {
  label: string; value: number | string; hint?: string; tone?: 'primary' | 'success' | 'warning' | 'danger' | 'default';
}) {
  return (
    <div className={`stat-card ${tone ? `tone-${tone}` : ''}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  );
}
