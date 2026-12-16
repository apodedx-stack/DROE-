import type { DroeModuleManifest } from '../types';

export interface AgentTaskApprovalContract {
  taskId: string;
  actionDescription: string;
  approvedByUser: boolean;
}

export const TASK_AGENT_MODULE: DroeModuleManifest = {
  id: 'task-agent',
  nameAr: 'وكيل الذكاء الاصطناعي لتنفيذ المهام بموافقة المستخدم',
  summaryAr: 'هيكل تنفيذ المهام المتسلسلة مع إلزامية تأكيد المستخدم قبل كل إجراء.',
  status: 'planned',
  requiresUserConsent: true,
  targetTrack: 'v2-public',
};
