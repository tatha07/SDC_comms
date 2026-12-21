// Mirrors the server DTOs (see docs/CONTRACT.md).

export type Role = 'MANAGEMENT' | 'DEPT_LEAD' | 'DEPT_CO_LEAD' | 'MEMBER';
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
  kind: 'management' | 'department';
  scope: 'club' | { department: DepartmentRef };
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
  MANAGEMENT: 'Club Management',
  DEPT_LEAD: 'Department Lead',
  DEPT_CO_LEAD: 'Department Co-Lead',
  MEMBER: 'Member',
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
  return role === 'MANAGEMENT' || role === 'DEPT_LEAD' || role === 'DEPT_CO_LEAD';
}
