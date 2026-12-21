import { User, Task, TaskAssignment, Subtask, Tag } from '../generated/client';

// DTO serializers shared across services (see docs/CONTRACT.md for shapes).

type DbUser = User;
type DbTag = Tag;

export function userDTO(u: DbUser & { department?: { id: string; name: string; slug: string } | null }) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    department: u.department
      ? { id: u.department.id, name: u.department.name, slug: u.department.slug }
      : null,
  };
}

export function userRef(u: DbUser) {
  return { id: u.id, name: u.name };
}

export function tagRef(t: DbTag) {
  return { id: t.id, name: t.name, color: t.color ?? null };
}

type AssignmentWithUser = TaskAssignment & { user: DbUser };

export function assignmentDTO(a: AssignmentWithUser) {
  return {
    id: a.id,
    user: userDTO(a.user),
    status: a.status,
    rejectionReason: a.rejectionReason ?? null,
    rejectedAt: a.rejectedAt ? a.rejectedAt.toISOString() : null,
  };
}

type SubtaskWithRefs = Subtask & {
  assignee?: DbUser | null;
  tags?: (Tag & { tag: DbTag })[] | Tag[];
};

export function subtaskDTO(s: SubtaskWithRefs) {
  const tags = ((s.tags ?? []) as unknown[]).map((raw) => {
    const t = raw as { tag?: DbTag } & Partial<DbTag>;
    return t.tag ?? (t as DbTag);
  }).filter(Boolean) as DbTag[];
  return {
    id: s.id,
    title: s.title,
    description: s.description ?? '',
    assignee: s.assignee ? userDTO(s.assignee) : null,
    status: s.status,
    deadline: s.deadline ? s.deadline.toISOString() : null,
    tags: tags.map(tagRef),
    createdById: s.createdById,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}

export type TaskCardShape = ReturnType<typeof taskCardDTO>;

type TaskCardRelations = Task & {
  department: { id: string; name: string; slug: string };
  creator: DbUser;
  coordinator?: DbUser | null;
  tags?: Array<{ tag: DbTag }>;
  assignments?: AssignmentWithUser[];
  subtasks?: Subtask[];
  project?: { id: string; name: string } | null;
};

export function taskCardDTO(t: TaskCardRelations) {
  const assignments = t.assignments ?? [];
  const subtasks = t.subtasks ?? [];
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    department: t.department,
    createdById: t.createdById,
    creatorName: t.creator.name,
    deadline: t.deadline ? t.deadline.toISOString() : null,
    tags: (t.tags ?? []).map((tt) => tagRef(tt.tag)),
    assignees: assignments.filter((a) => a.status !== 'REJECTED').map((a) => userRef(a.user)),
    coordinatorName: t.coordinator ? t.coordinator.name : null,
    assignmentCount: assignments.filter((a) => a.status !== 'REJECTED').length,
    submittedCount: assignments.filter((a) => a.status === 'SUBMITTED').length,
    acceptedSubtasks: subtasks.filter((s) => s.status === 'ACCEPTED').length,
    totalSubtasks: subtasks.length,
    projectId: t.projectId ?? null,
    projectName: t.project?.name ?? null,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}
