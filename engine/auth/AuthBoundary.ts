/**
 * Future Cloud Authentication & User-Scoped Storage Boundary.
 * V1 runs purely local-first unless Firebase/Database is explicitly provisioned
 * and approved by the user. This boundary ensures sessions and keys remain
 * ready for user-scoped separation without faking cloud persistence.
 */

export interface CloudAuthUser {
  uid: string;
  email?: string;
  displayName?: string;
  provider: 'local-guest' | 'firebase' | 'oauth';
}

export interface CloudSyncStatusReport {
  mode: 'local-only' | 'cloud-ready' | 'cloud-synced';
  provider: string;
  authConfigured: boolean;
  syncActive: boolean;
  noteAr: string;
}

export interface CloudSyncAdapterContract {
  readonly mode: 'local-only' | 'cloud-synced';
  isConfigured(): boolean;
  getCurrentUser(authHeader?: string): Promise<CloudAuthUser>;
  pushSnapshot?(uid: string, encryptedPayload: string): Promise<{ syncedAt: number }>;
  pullSnapshot?(uid: string): Promise<{ encryptedPayload: string; syncedAt: number } | null>;
}

export class LocalAuthBoundary implements CloudSyncAdapterContract {
  public readonly mode = 'local-only' as const;

  public isConfigured(): boolean {
    return false;
  }

  public async getCurrentUser(): Promise<CloudAuthUser> {
    return {
      uid: 'local-user',
      provider: 'local-guest',
    };
  }
}

export function getServerCloudSyncStatus(): CloudSyncStatusReport {
  const syncProvider = process.env.DROE_SYNC_PROVIDER?.trim() || 'local-only';
  const hasRemoteConfig =
    syncProvider !== 'local-only' &&
    Boolean(process.env.DROE_SYNC_ENDPOINT?.trim());

  if (!hasRemoteConfig) {
    return {
      mode: 'local-only',
      provider: 'Local Storage + JSON Backup',
      authConfigured: false,
      syncActive: false,
      noteAr:
        'البنية السحابية والمصادقة جاهزتان معمارياً، ويعمل التطبيق حالياً بوضع محلي آمن (Local-First) دون ادعاء مزامنة سحابية حتى يتم تفعيل قاعدة بيانات ومصادقة فعلياً.',
    };
  }

  return {
    mode: 'cloud-ready',
    provider: syncProvider,
    authConfigured: Boolean(process.env.DROE_AUTH_ISSUER?.trim()),
    syncActive: false,
    noteAr:
      'تم رصد إعداد مزامنة مبدئي على الخادم، لكن المزامنة الفعلية لا تُفعّل قبل اختبار المصادقة والتخزين.',
  };
}
