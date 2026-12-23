// Mirrors the server DTOs (see docs/CONTRACT.md).

export type Role = 'LEAD' | 'CO_LEAD' | 'CORE_MEMBER';
export type TaskStatus = 'ASSIGNED' | 'IN_PROGRESS' | 'UNDER_REVIEW' | 'CHANGES_REQUESTED' | 'COMPLETED';
export type AssignmentStatus = 'ACTIVE' | 'SUBMITTED' | 'REJECTED';
export type SubtaskStatus = 'ASSIGNED' | 'IN_PROGRESS' | 'SUBMITTED' | 'ACCEPTED' | 'CHANGES_REQUESTED';

export interface DepartmentRef { id: string; name: string; slug: string }
export interface UserRef { id: string; name: string }

export interface UserDTO {
  id: string; name: string; email: string; role: Role; department: DepartmentRef | null;
}

export interface Department {
  id: string; name: string; slug: string; description?: string | null;
  _count?: { tasks?: number; users?: number };
}

export interface Tag { id: string; name: string; color: string | null }

export interface TaskAssignmentDTO {
  id: string; user: UserDTO; status: AssignmentStatus;
  rejectionReason?: string | null; rejectedAt?: string | null;
}

export interface SubtaskDTO {
  id: string; title: string; description: string; assignee: UserDTO | null;
  status: SubtaskStatus; deadline: string | null; tags: Tag[];
  createdById: string; createdAt: string; updatedAt: string;
}

export interface TaskCardDTO {
  id: string; title: string; status: TaskStatus; department: DepartmentRef;
  createdById: string; creatorName: string; deadline: string | null;
  tags: Tag[]; assignees: UserRef[]; coordinatorName: string | null;
  assignmentCount: number; submittedCount: number;
  acceptedSubtasks: number; totalSubtasks: number;
  projectId: string | null; projectName: string | null;
  createdAt: string; updatedAt: string;
}

export interface TaskDetailDTO extends TaskCardDTO {
  description: string; assignments: TaskAssignmentDTO[]; subtasks: SubtaskDTO[];
  project: { id: string; name: string } | null;
  myAssignment: TaskAssignmentDTO | null;
  coordinatorId: string | null; isCoordinator: boolean; isCreator: boolean;
}

export interface MessageDTO {
  id: string; taskId: string; author: UserRef; body: string;
  parentId: string | null; createdAt: string;
}

export interface AnnouncementDTO {
  id: string; title: string; body: string; author: UserRef;
  department: DepartmentRef | null; pinned: boolean; createdAt: string;
}

export interface NotificationDTO {
  id: string; type: string; title: string; body: string;
  taskId: string | null; announcementId: string | null; read: boolean; createdAt: string;
}

export interface MilestoneDTO { id: string; title: string; dueDate: string | null }

export interface ProjectDTO {
  id: string; name: string; description: string;
  department: DepartmentRef; deadline: string | null;
  milestones: MilestoneDTO[]; taskCount: number; creatorName: string; createdAt: string;
}

export interface ActivityDTO {
  id: string; type: string; detail: string | null; actorName: string | null; createdAt: string;
}

export interface LeadershipDashboardDTO {
  kind: 'department';
  scope: { department: DepartmentRef };
  stats: {
    total: number; completed: number; inProgress: number; underReview: number;
    changesRequested: number; overdue: number; pendingApproval: number; rejectedAssignments: number;
  };
  departmentProgress: Array<{ department: DepartmentRef; total: number; completed: number; overdue: number }>;
  upcomingDeadlines: TaskCardDTO[];
  pendingApprovals: TaskCardDTO[];
  recentActivity: ActivityDTO[];
  rejections: TaskCardDTO[];
}

export interface MemberDashboardDTO {
  kind: 'member';
  assignedTasks: TaskCardDTO[];
  inHand: Array<SubtaskDTO & { taskTitle: string; taskId: string }>;
  completedTasks: TaskCardDTO[];
  upcomingDeadlines: TaskCardDTO[];
}

export type DashboardDTO = LeadershipDashboardDTO | MemberDashboardDTO;

export const ROLE_LABEL: Record<Role, string> = {
  LEAD: 'Lead',
  CO_LEAD: 'Co-Lead',
  CORE_MEMBER: 'Core Member',
};

export const STATUS_LABEL: Record<TaskStatus, string> = {
  ASSIGNED: 'Assigned',
  IN_PROGRESS: 'In Progress',
  UNDER_REVIEW: 'Under Review',
  CHANGES_REQUESTED: 'Changes Requested',
  COMPLETED: 'Completed',
};

export const SUBTASK_STATUS_LABEL: Record<SubtaskStatus, string> = {
  ASSIGNED: 'Assigned',
  IN_PROGRESS: 'In Progress',
  SUBMITTED: 'Submitted',
  ACCEPTED: 'Accepted',
  CHANGES_REQUESTED: 'Changes Requested',
};

export function isLeadershipRole(role: Role): boolean {
  return role === 'LEAD' || role === 'CO_LEAD';
}

/**
 * Defensive 'notification:new' payload extractor. The server emits the bare
 * NotificationDTO (see server/src/services/notifications.service.ts); the
 * wrapper shape is tolerated for forward-compat. Returns null for anything
 * that is not recognizably a notification so callers can ignore junk events.
 */
export function asNotificationDTO(payload: unknown): NotificationDTO | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as { notification?: unknown };
  const candidate = (p.notification && typeof p.notification === 'object') ? p.notification : payload;
  const n = candidate as Partial<NotificationDTO> & Record<string, unknown>;
  if (typeof n.id !== 'string' || typeof n.title !== 'string') return null;
  return {
    id: n.id,
    type: typeof n.type === 'string' ? n.type : '',
    title: n.title,
    body: typeof n.body === 'string' ? n.body : '',
    taskId: typeof n.taskId === 'string' ? n.taskId : null,
    announcementId: typeof n.announcementId === 'string' ? n.announcementId : null,
    read: n.read === true,
    createdAt: typeof n.createdAt === 'string' ? n.createdAt : new Date().toISOString(),
  };
}
