import { Router } from 'express';
import { z } from 'zod';
import { aw, httpError } from '../lib/errors';
import { prisma } from '../db';
import { isLeadership, canOperateInDepartment } from '../lib/auth-middleware';
import { requireUser, isoDateSchema } from '../services/tasks.service';

const router = Router();

type ProjectRow = {
  id: string;
  name: string;
  description: string;
  deadline: Date | null;
  createdAt: Date;
  department: { id: string; name: string; slug: string } | null;
  milestones: Array<{ id: string; title: string; dueDate: Date | null }>;
  createdBy: { name: string } | null;
  _count: { tasks: number };
};

const PROJECT_INCLUDE = {
  department: { select: { id: true, name: true, slug: true } },
  milestones: { orderBy: { createdAt: 'asc' } },
  createdBy: true,
  _count: { select: { tasks: true } },
} as const;

function projectDTO(p: ProjectRow) {
  return {
    id: p.id,
    name: p.name,
    description: p.description ?? '',
    department: p.department ? { id: p.department.id, name: p.department.name, slug: p.department.slug } : null,
    deadline: p.deadline ? p.deadline.toISOString() : null,
    milestones: p.milestones.map((m) => ({
      id: m.id,
      title: m.title,
      dueDate: m.dueDate ? m.dueDate.toISOString() : null,
    })),
    taskCount: p._count.tasks,
    creatorName: p.createdBy?.name ?? null,
    createdAt: p.createdAt.toISOString(),
  };
}

// GET / — any authenticated user: all projects with department, milestones,
// creator name and task count.
router.get('/', aw(async (req, res) => {
  requireUser(req);
  const projects = await prisma.project.findMany({ include: PROJECT_INCLUDE, orderBy: { createdAt: 'desc' } });
  res.json({ projects: projects.map(projectDTO) });
}));

const createProjectSchema = z.object({
  name: z.string().min(1, 'Project name is required').max(200, 'Project name is too long (200 characters max)'),
  description: z
    .string()
    .max(10_000, 'Description is too long (10000 characters max)')
    .optional()
    .transform((v) => v ?? ''),
  departmentId: z.string().min(1, 'Department is required').max(200, 'Invalid department id'),
  deadline: isoDateSchema.optional(),
});

// POST / — leadership only, scoped to a department they can operate in.
router.post('/', aw(async (req, res) => {
  const user = requireUser(req);
  if (!isLeadership(user)) throw httpError(403, 'Only leadership can create projects');
  const input = createProjectSchema.parse(req.body);
  if (!canOperateInDepartment(user, input.departmentId)) {
    throw httpError(403, 'You can only create projects in your own department');
  }
  const department = await prisma.department.findUnique({ where: { id: input.departmentId } });
  if (!department) throw httpError(404, 'Department not found');
  const project = await prisma.project.create({
    data: {
      name: input.name,
      description: input.description,
      departmentId: input.departmentId,
      createdById: user.id,
      deadline: input.deadline ?? null,
    },
    include: PROJECT_INCLUDE,
  });
  res.json({ project: projectDTO(project) });
}));

const milestoneSchema = z.object({
  title: z.string().min(1, 'Milestone title is required').max(200, 'Milestone title is too long (200 characters max)'),
  dueDate: isoDateSchema.optional(),
});

// POST /:id/milestones — leadership, scoped by the project's department.
router.post('/:id/milestones', aw(async (req, res) => {
  const user = requireUser(req);
  if (!isLeadership(user)) throw httpError(403, 'Only leadership can add milestones');
  const project = await prisma.project.findUnique({ where: { id: req.params.id } });
  if (!project) throw httpError(404, 'Project not found');
  if (!canOperateInDepartment(user, project.departmentId)) {
    throw httpError(403, 'You can only add milestones to projects in your own department');
  }
  const input = milestoneSchema.parse(req.body);
  const milestone = await prisma.milestone.create({
    data: { projectId: project.id, title: input.title, dueDate: input.dueDate ?? null },
  });
  res.json({
    milestone: {
      id: milestone.id,
      title: milestone.title,
      dueDate: milestone.dueDate ? milestone.dueDate.toISOString() : null,
    },
  });
}));

export default router;
