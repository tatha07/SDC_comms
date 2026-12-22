import { Link } from 'react-router-dom';
import { ReactNode } from 'react';
import { TaskCardDTO } from '../types';
import { StatusBadge } from './Badge';
import { AvatarStack } from './Avatar';
import { TagChips } from './TagChip';
import { Icons } from './icons';
import { deadlineMeta, relTime } from '../utils';
import ProgressBar from './ProgressBar';

export function DeadlineChip({ iso }: { iso: string | null }) {
  const meta = deadlineMeta(iso);
  if (!meta) return null;
  return (
    <span className={`deadline-chip ${meta.overdue ? 'overdue' : ''} ${meta.soon ? 'soon' : ''}`}>
      <Icons.calendar /> {meta.label}
    </span>
  );
}

/**
 * Task list row. The whole card is a link to the task detail; `actions` is an
 * optional slot rendered OUTSIDE the link (a separate accessible element, never
 * a nested clickable) so keyboard/screen-reader users get two distinct targets.
 */
export default function TaskCard({ task, actions }: { task: TaskCardDTO; actions?: ReactNode }) {
  return (
    <div className="task-row-wrap">
      <Link to={`/tasks/${task.id}`} className="task-row" style={{ textDecoration: 'none', color: 'inherit' }}>
        <div className="task-main">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <StatusBadge status={task.status} />
            <span className="task-title">{task.title}</span>
            {task.projectName && <span className="tag-chip">{task.projectName}</span>}
          </div>
          <div className="task-meta">
            <span className="mono muted">#{task.id.slice(0, 6)}</span>
            <span>{task.department.name}</span>
            <span>· created by {task.creatorName}</span>
            {task.coordinatorName && <span>· coord. {task.coordinatorName}</span>}
            <span>· updated {relTime(task.updatedAt)}</span>
            <TagChips tags={task.tags} />
          </div>
          {task.totalSubtasks > 0 && (
            <div style={{ marginTop: 8, maxWidth: 320 }}>
              <ProgressBar value={task.acceptedSubtasks} max={task.totalSubtasks} done={task.acceptedSubtasks === task.totalSubtasks} />
              <div className="muted small" style={{ marginTop: 2 }}>
                {task.acceptedSubtasks}/{task.totalSubtasks} subtasks accepted
              </div>
            </div>
          )}
        </div>
        <div className="task-side">
          <DeadlineChip iso={task.deadline} />
          {task.assignees.length > 0 && <AvatarStack users={task.assignees} />}
          {task.assignees.length === 0 && <span className="muted small">unassigned</span>}
        </div>
      </Link>
      {actions ? <div className="task-row-actions">{actions}</div> : null}
    </div>
  );
}
