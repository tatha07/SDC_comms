import { ReactNode } from 'react';
import { STATUS_LABEL, SUBTASK_STATUS_LABEL, TaskStatus, SubtaskStatus, AssignmentStatus } from '../types';

type Tone = 'neutral' | 'indigo' | 'amber' | 'orange' | 'green' | 'red' | 'gray';

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function StatusBadge({ status }: { status: TaskStatus | SubtaskStatus | AssignmentStatus }) {
  const label =
    STATUS_LABEL[status as TaskStatus] ?? SUBTASK_STATUS_LABEL[status as SubtaskStatus] ?? status;
  return <span className={`badge status-badge st-${status}`}>{label}</span>;
}

export function RoleBadge({ role }: { role: string }) {
  const tone: Tone =
    role === 'LEAD' ? 'amber' : role === 'CO_LEAD' ? 'orange' : 'gray';
  const label =
    role === 'LEAD' ? 'Lead' : role === 'CO_LEAD' ? 'Co-Lead' : 'Core Member';
  return <span className={`badge ${tone}`}>{label}</span>;
}
