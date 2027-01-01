import { FormEvent, useState } from 'react';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import EmptyState from '../components/EmptyState';
import Modal from '../components/Modal';
import { Badge } from '../components/Badge';
import { Field, Input, Select, Textarea } from '../components/Field';
import { LoadingBlock } from '../components/Spinner';
import { Icons } from '../components/icons';
import { useToast } from '../components/Toast';
import { useAuth } from '../auth';
import { api } from '../api';
import { useData } from '../hooks';
import { AnnouncementDTO, Department } from '../types';
import { isDevAccount, isLeadTeam, relTime } from '../utils';
import '../styles/pages-core.css';

type FeedFilter = 'all' | 'club' | 'dept';

function PinIcon() {
  return (
    <svg
      viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    >
      <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function AnnouncementItem({ a }: { a: AnnouncementDTO }) {
  const [expanded, setExpanded] = useState(false);
  const isLong = a.body.length > 400 || a.body.split('\n').length > 8;
  return (
    <article className={`card announcement-card ${a.pinned ? 'pinned' : ''}`}>
      <div className="announcement-head">
        <div className="announcement-title">{a.title}</div>
        {a.pinned && <span className="announcement-pin"><PinIcon /> Pinned</span>}
      </div>
      <div className={`announcement-body ${isLong && !expanded ? 'clamped' : ''}`}>{a.body}</div>
      {isLong && (
        <button type="button" className="link-btn" onClick={() => setExpanded((x) => !x)}>
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
      <div className="announcement-foot">
        <span className="foot-author">{a.author.name}</span>
        <span className="sep">·</span>
        {a.department ? <span className="tag-chip">{a.department.name}</span> : <Badge tone="indigo">Club-wide</Badge>}
        <span className="sep">·</span>
        <span>{relTime(a.createdAt)}</span>
      </div>
    </article>
  );
}

export default function Announcements() {
  const { user } = useAuth();
  const { data, error, loading, refresh } = useData<{ announcements: AnnouncementDTO[] }>('/api/announcements');
  const { push } = useToast();
  const [filter, setFilter] = useState<FeedFilter>('all');
  const [composeOpen, setComposeOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [pinned, setPinned] = useState(false);
  const [posting, setPosting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Leads and co-leads publish announcements for their own department only (no club-wide
  // option) — the seeded dev account may publish for ANY department (its club-wide powers).
  const isDev = isDevAccount(user);
  const canCompose = !!user && isLeadTeam(user) && (!!user.department || isDev);

  // Department picker for the dev account (regular leads publish to their own fixed department).
  const { data: departmentsData } = useData<{ departments: Department[] }>(isDev ? '/api/departments' : null);
  const departments = departmentsData?.departments ?? [];
  const [targetDeptId, setTargetDeptId] = useState('');

  if (!user) return null;

  const announcements = data?.announcements ?? [];
  const clubWide = announcements.filter((a) => !a.department);
  const myDept = announcements.filter((a) => a.department && user.department && a.department.id === user.department.id);
  const visible = filter === 'all' ? announcements : filter === 'club' ? clubWide : myDept;

  const openCompose = () => {
    setTitle('');
    setBody('');
    setPinned(false);
    setFormError(null);
    setTargetDeptId('');
    setComposeOpen(true);
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!title.trim() || !body.trim()) {
      setFormError('Title and body are required.');
      return;
    }
    if (isDev && !targetDeptId) {
      setFormError('Select a department to publish to.');
      return;
    }
    setPosting(true);
    setFormError(null);
    try {
      await api.post('/api/announcements', {
        title: title.trim(),
        body: body.trim(),
        pinned,
        departmentId: isDev ? targetDeptId : user.department!.id,
      });
      push('Announcement published', 'success');
      setComposeOpen(false);
      refresh();
    } catch (err) {
      push((err as Error).message || 'Failed to publish the announcement', 'error');
    } finally {
      setPosting(false);
    }
  };

  return (
    <div className="page">
      <PageHeader
        title="Announcements"
        subtitle="Announcements from the leads and co-leads of your department."
        actions={canCompose ? (
          <Button variant="primary" icon={<Icons.plus />} onClick={openCompose}>New announcement</Button>
        ) : undefined}
      />

      {error && (
        <div className="error-banner" role="alert">
          <Icons.alert />
          <span className="error-text">Couldn't load announcements. {error}</span>
          <Button size="sm" variant="secondary" onClick={refresh}>Retry</Button>
        </div>
      )}

      {loading && !data ? (
        <LoadingBlock label="Loading announcements…" />
      ) : (
        <>
          <div className="chip-row">
            <button type="button" className={`chip ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}>
              All <span className="chip-count">{announcements.length}</span>
            </button>
            <button type="button" className={`chip ${filter === 'club' ? 'active' : ''}`} onClick={() => setFilter('club')}>
              Club-wide <span className="chip-count">{clubWide.length}</span>
            </button>
            <button type="button" className={`chip ${filter === 'dept' ? 'active' : ''}`} onClick={() => setFilter('dept')}>
              My Department <span className="chip-count">{myDept.length}</span>
            </button>
          </div>

          {visible.length === 0 ? (
            <EmptyState
              icon={<Icons.flag />}
              title="No announcements here yet"
              hint={
                filter === 'club'
                  ? 'No club-wide announcements have been published.'
                  : filter === 'dept'
                    ? 'No announcements from your department yet.'
                    : 'Announcements from leadership will appear in this feed.'
              }
            />
          ) : (
            <div className="announcement-list">
              {visible.map((a) => <AnnouncementItem key={a.id} a={a} />)}
            </div>
          )}
        </>
      )}

      <Modal
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        title="New announcement"
        footer={
          <>
            <Button variant="ghost" onClick={() => setComposeOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={posting} onClick={() => submit()}>Publish</Button>
          </>
        }
      >
        <form onSubmit={submit}>
          <Field label="Title">
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="What is this announcement about?"
              maxLength={120}
              autoFocus
            />
          </Field>
          <Field label="Body">
            <Textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Write the announcement…"
              style={{ minHeight: 132 }}
            />
          </Field>
          <Field
            label="Audience"
            hint={isDev ? 'The dev account publishes to any department it selects.' : 'Leads and co-leads publish to their own department.'}
          >
            {isDev ? (
              <Select value={targetDeptId} onChange={(e) => setTargetDeptId(e.target.value)}>
                <option value="">
                  {departments.length ? 'Publish to department…' : 'Loading departments…'}
                </option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </Select>
            ) : (
              <div className="audience-fixed">My department ({user.department?.name})</div>
            )}
          </Field>
          <div className="check-row">
            <input
              type="checkbox"
              id="announcement-pinned"
              checked={pinned}
              onChange={(e) => setPinned(e.target.checked)}
            />
            <label htmlFor="announcement-pinned">
              Pin to top <span className="check-hint">Pinned announcements stay first in the feed.</span>
            </label>
          </div>
          {formError && <div className="field" style={{ color: 'var(--danger)', fontSize: 12.5, fontWeight: 500 }}>{formError}</div>}
        </form>
      </Modal>
    </div>
  );
}
