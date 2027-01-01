import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { env } from '../env';
import { prisma } from '../db';
import { getTaskParticipants } from '../lib/participants';

/**
 * Email policy (docs/CONTRACT.md): email is sent ONLY when a task is assigned — one
 * message per assignee. Everything else uses in-app notifications. The provider is
 * configurable via SMTP_* env vars; without SMTP_HOST the send is logged and skipped
 * so local development works without a mail server.
 */

let transporter: Transporter | null = null;
let mocked = false;

export function setEmailMock(): void {
  mocked = true;
}

export function emailLog(): { to: string; subject: string }[] {
  return sentEmails.slice();
}
const sentEmails: { to: string; subject: string }[] = [];

function getTransporter(): Transporter | null {
  if (mocked) return null; // tests inspect emailLog()
  if (!env.smtp.host) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure: env.smtp.port === 465,
      auth: env.smtp.user ? { user: env.smtp.user, pass: env.smtp.pass } : undefined,
    });
  }
  return transporter;
}

interface AssignmentEmailInput {
  taskTitle: string;
  taskDescription: string;
  departmentName: string;
  deadline: Date | null;
  taskId: string;
  creatorName: string;
}

export async function sendTaskAssignmentEmails(userIds: string[], task: AssignmentEmailInput): Promise<void> {
  if (userIds.length === 0) return;
  const users = await prisma.user.findMany({ where: { id: { in: userIds } } });

  for (const user of users) {
    const subject = `New task assigned: ${task.taskTitle}`;
    const deadline = task.deadline
      ? `Deadline: ${task.deadline.toISOString().slice(0, 16).replace('T', ' ')} UTC`
      : 'No deadline set';
    const body = [
      `Hi ${user.name},`,
      '',
      `${task.creatorName} assigned you a task in SDC Workspace.`,
      '',
      `Task: ${task.taskTitle}`,
      `Department: ${task.departmentName}`,
      deadline,
      `Open it here: ${env.appUrl}/tasks/${task.taskId}`,
      '',
      task.taskDescription ? '---' : '',
      task.taskDescription ?? '',
      '--',
      'SDC Workspace',
    ].filter((line) => line !== undefined).join('\n');

    const t = getTransporter();
    if (t) {
      try {
        await t.sendMail({ to: user.email, subject, text: body, from: env.smtp.from });
      } catch (e) {
        console.error('[email] send failed', (e as Error).message);
      }
    } else if (mocked) {
      // Test-mode delivery log ONLY: recording production SMTP sends here would grow
      // the array for the life of the process (unbounded memory).
      sentEmails.push({ to: user.email, subject });
    } else {
      console.log(`EMAIL_SKIPPED (no SMTP configured) to=${user.email} subject="${subject}"`);
    }
  }
}

// convenience re-export for the deadline scanner
export { getTaskParticipants };
