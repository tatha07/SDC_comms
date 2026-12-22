import { useMemo, useState } from 'react';
import { ROLE_LABEL, UserDTO } from '../types';
import { Avatar } from './Avatar';
import { Input } from './Field';
import { Icons } from './icons';

/** Multi-select member picker with an optional coordinator designation (star). */
export default function UserPicker({ users, selected, onChange, coordinatorId, onCoordinatorChange, single, lockSelection }: {
  users: UserDTO[];
  selected: string[];
  onChange: (ids: string[]) => void;
  coordinatorId?: string | null;
  onCoordinatorChange?: (id: string | null) => void;
  single?: boolean;
  /** When true, the selection cannot be toggled — only the coordinator star stays interactive. */
  lockSelection?: boolean;
}) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(
    () => users.filter((u) => u.name.toLowerCase().includes(query.toLowerCase()) || u.email.toLowerCase().includes(query.toLowerCase())),
    [users, query]
  );

  const toggle = (id: string) => {
    if (lockSelection) return; // selection fixed (coordinator-only mode)
    if (single) { onChange([id]); return; }
    if (selected.includes(id)) {
      onChange(selected.filter((x) => x !== id));
      if (coordinatorId === id && onCoordinatorChange) onCoordinatorChange(null);
    } else {
      onChange([...selected, id]);
    }
  };

  return (
    <div className="picker">
      <div className="picker-head">
        <Input placeholder="Search members…" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="picker-list">
        {filtered.length === 0 && <div className="picker-empty">No matching members</div>}
        {filtered.map((u) => (
          <div key={u.id} className={`picker-row ${selected.includes(u.id) ? 'selected' : ''}`} onClick={() => toggle(u.id)}>
            <span className="check">{selected.includes(u.id) && <Icons.check />}</span>
            <Avatar name={u.name} size="sm" />
            <span>
              <div style={{ fontWeight: 600 }}>{u.name}</div>
              <div className="muted small">{ROLE_LABEL[u.role] ?? u.role}</div>
            </span>
            {onCoordinatorChange && selected.includes(u.id) && (
              <button
                type="button"
                className="coord-star"
                title={coordinatorId === u.id ? 'Designated coordinator — click to revoke' : 'Designate as coordinator'}
                onClick={(e) => {
                  e.stopPropagation();
                  onCoordinatorChange(coordinatorId === u.id ? null : u.id);
                }}
              >
                <Icons.star /> {coordinatorId === u.id ? 'Coordinator' : 'Set coordinator'}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
