import { Notification } from '../models';

export type NotificationType =
  | 'TASK_ASSIGNED'
  | 'TASK_SUBMITTED'
  | 'TASK_APPROVED'
  | 'TASK_REJECTED'
  | 'TASK_OVERDUE'
  | 'COURSE_ASSIGNED'
  | 'CERTIFICATE_ISSUED'
  | 'ANNOUNCEMENT'
  | 'VISIT_SCHEDULED'
  | 'SYSTEM';

interface CreateNotificationInput {
  userId: string;
  organizationId: string;
  type: NotificationType;
  title: string;
  body: string;
  entityType?: string;
  entityId?: string;
  metadata?: Record<string, any>;
}

/**
 * Create an in-app notification. Failures are logged but never throw
 * so they do not break the primary business flow.
 */
export async function createNotification(input: CreateNotificationInput): Promise<void> {
  try {
    await Notification.create({
      userId: input.userId,
      organizationId: input.organizationId,
      type: input.type,
      title: input.title,
      body: input.body,
      metadata: {
        ...(input.metadata || {}),
        entityType: input.entityType || null,
        entityId: input.entityId || null,
      },
      isRead: false,
    });
  } catch (err: any) {
    console.error('[NotificationService] Failed to create notification:', err?.message || err);
  }
}

export async function notifyTaskAssigned(params: {
  assigneeId: string;
  organizationId: string;
  taskId: string;
  taskTitle: string;
  assignerName?: string;
}): Promise<void> {
  await createNotification({
    userId: params.assigneeId,
    organizationId: params.organizationId,
    type: 'TASK_ASSIGNED',
    title: 'Nouvelle mission assignée',
    body: params.assignerName
      ? `${params.assignerName} vous a assigné la mission « ${params.taskTitle} ». Ouvrez-la pour commencer.`
      : `Une nouvelle mission vous a été assignée : « ${params.taskTitle} ». Ouvrez-la pour commencer.`,
    entityType: 'task',
    entityId: params.taskId,
    metadata: { taskId: params.taskId, taskTitle: params.taskTitle },
  });
}

export async function notifyTaskSubmitted(params: {
  managerId: string;
  organizationId: string;
  taskId: string;
  taskTitle: string;
  submitterName: string;
}): Promise<void> {
  await createNotification({
    userId: params.managerId,
    organizationId: params.organizationId,
    type: 'TASK_SUBMITTED',
    title: 'Mission soumise pour validation',
    body: `${params.submitterName} a soumis « ${params.taskTitle} ». Consultez les réponses et approuvez ou rejetez.`,
    entityType: 'task',
    entityId: params.taskId,
    metadata: { taskId: params.taskId, taskTitle: params.taskTitle, submitterName: params.submitterName },
  });
}

export async function notifyTaskValidated(params: {
  assigneeId: string;
  organizationId: string;
  taskId: string;
  taskTitle: string;
  approved: boolean;
  note?: string;
}): Promise<void> {
  await createNotification({
    userId: params.assigneeId,
    organizationId: params.organizationId,
    type: params.approved ? 'TASK_APPROVED' : 'TASK_REJECTED',
    title: params.approved ? 'Mission approuvée' : 'Mission rejetée',
    body: params.approved
      ? `Votre mission « ${params.taskTitle} » a été approuvée. Ouvrez-la pour revoir votre compte rendu.`
      : `Votre mission « ${params.taskTitle} » a été rejetée.${params.note ? ` Motif : ${params.note}` : ''} Vous pouvez consulter le détail.`,
    entityType: 'task',
    entityId: params.taskId,
    metadata: { taskId: params.taskId, taskTitle: params.taskTitle, approved: params.approved, note: params.note || null },
  });
}

export async function notifyCertificateIssued(params: {
  userId: string;
  organizationId: string;
  certificateId: string;
  courseTitle: string;
  score?: number;
}): Promise<void> {
  await createNotification({
    userId: params.userId,
    organizationId: params.organizationId,
    type: 'CERTIFICATE_ISSUED',
    title: 'Certificate earned',
    body: `You earned a certificate for "${params.courseTitle}"${
      params.score != null ? ` (score: ${params.score}%)` : ''
    }.`,
    entityType: 'certificate',
    entityId: params.certificateId,
  });
}
