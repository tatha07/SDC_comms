import { Tag } from '../types';

export function TagChip({ tag }: { tag: Tag }) {
  return (
    <span className="tag-chip" style={tag.color ? { background: `${tag.color}1a`, color: tag.color } : undefined}>
      {tag.name}
    </span>
  );
}

export function TagChips({ tags, max = 4 }: { tags: Tag[]; max?: number }) {
  if (!tags.length) return null;
  const shown = tags.slice(0, max);
  return (
    <>
      {shown.map((t) => <TagChip key={t.id} tag={t} />)}
      {tags.length > max && <span className="tag-chip">+{tags.length - max}</span>}
    </>
  );
}
