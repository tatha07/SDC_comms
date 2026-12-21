import { useMemo, useState } from 'react';
import { api } from '../api';
import { Tag } from '../types';
import { Icons } from './icons';
import { TagChip } from './TagChip';
import { Input } from './Field';

/** Multi-select tag picker. Leadership users can also create new tags inline. */
export default function TagPicker({ tags, selected, onChange, canCreate }: {
  tags: Tag[]; selected: string[]; onChange: (ids: string[]) => void; canCreate: boolean;
}) {
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filtered = useMemo(
    () => tags.filter((t) => t.name.toLowerCase().includes(query.toLowerCase())),
    [tags, query]
  );

  const toggle = (id: string) => {
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  };

  const createTag = async () => {
    const name = query.trim();
    if (!name || creating) return;
    setCreating(true);
    setError(null);
    try {
      const d = await api.post<{ tag: Tag }>('/api/tags', { name });
      onChange([...selected, d.tag.id]);
      setQuery('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const exactExists = tags.some((t) => t.name.toLowerCase() === query.trim().toLowerCase());

  return (
    <div className="picker">
      <div className="picker-head">
        <Input placeholder="Filter or create tags…" value={query} onChange={(e) => setQuery(e.target.value)} />
        {canCreate && query.trim() && !exactExists && (
          <button className="btn sm secondary" onClick={createTag} disabled={creating} type="button">
            <Icons.plus /> Create
          </button>
        )}
      </div>
      <div className="picker-list">
        {filtered.length === 0 && <div className="picker-empty">{query ? 'No matching tags' : 'No tags yet'}</div>}
        {filtered.map((t) => (
          <button key={t.id} type="button" className={`picker-row ${selected.includes(t.id) ? 'selected' : ''}`} onClick={() => toggle(t.id)}>
            <span className="check">{selected.includes(t.id) && <Icons.check />}</span>
            <TagChip tag={t} />
          </button>
        ))}
      </div>
      {error && <div className="picker-empty" style={{ color: 'var(--danger)' }}>{error}</div>}
    </div>
  );
}
