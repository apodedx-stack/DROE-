export interface CloudSyncStatus {
  mode: 'local-only' | 'cloud-ready' | 'cloud-synced';
  providerName: string;
  isConfigured: boolean;
  noteAr: string;
}

export interface CloudSyncPort {
  getStatus(): CloudSyncStatus;
}

/**
 * Honest V1 Local-First CloudSyncPort implementation.
 * Backup & restore operate locally via validated JSON envelopes until
 * external authentication/database sync is explicitly provisioned by the user.
 */
export class LocalFirstSyncAdapter implements CloudSyncPort {
  public getStatus(): CloudSyncStatus {
    return {
      mode: 'local-only',
      providerName: 'Local Storage + JSON Backup',
      isConfigured: false,
      noteAr:
        'الوضع الحالي محلي بالكامل (Local-First) مع تصدير واستيراد JSON آمن. لم يُفعّل أي تخزين سحابي تلقائي دون إذنك.',
    };
  }
}
