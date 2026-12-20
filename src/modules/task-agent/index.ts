import type { DroeModuleManifest } from '../types';

export interface AgentTaskApprovalContract {
  taskId: string;
  actionDescription: string;
  approvedByUser: boolean;
}

export const TASK_AGENT_MODULE: DroeModuleManifest = {
  id: 'task-agent',
  nameAr: 'وكيل الذكاء الاصطناعي لتنفيذ المهام بموافقة المستخدم',
  summaryAr: 'تخطيط المهام وتنفيذ الإجراءات غير التدميرية خلف بوابة موافقة صريحة ActionApprovalGate مع سجل خطوات.',
  status: 'active',
  requiresUserConsent: true,
  targetTrack: 'v2-public',
};
