import { UserRef } from '../types';
import { avatarColor, initials } from '../utils';

export function Avatar({ name, size }: { name: string; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={`avatar ${size ? size : ''}`} style={{ background: avatarColor(name) }} title={name}>
      {initials(name)}
    </span>
  );
}

export function AvatarStack({ users, max = 5 }: { users: UserRef[]; max?: number }) {
  const shown = users.slice(0, max);
  const extra = users.length - shown.length;
  return (
    <span className="avatar-stack">
      {shown.map((u) => <Avatar key={u.id} name={u.name} size="sm" />)}
      {extra > 0 && (
        <span className="avatar sm" style={{ background: 'var(--text-2)' }}>+{extra}</span>
      )}
    </span>
  );
}
