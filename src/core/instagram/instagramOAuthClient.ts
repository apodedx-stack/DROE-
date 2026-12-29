export interface ConnectedInstagramAccount {
  id: string;
  username: string;
  accountType: string;
  profilePictureUrl?: string;
  grantedScopes: string[];
  canPublish: boolean;
  connectedAt: number;
}

export interface InstagramOAuthStatusPayload {
  configured: boolean;
  connected: boolean;
  redirectUri: string;
  requestedScopes: string[];
  activeAccountId: string | null;
  activeAccount: ConnectedInstagramAccount | null;
  accounts: ConnectedInstagramAccount[];
  capabilities: {
    oauthConnect: boolean;
    directPublish: boolean;
    scheduledAutoPublish: boolean;
    audienceInsights: boolean;
    noteAr: string;
  };
}

export interface InstagramPublishResponse {
  ok: boolean;
  publishedMediaId?: string;
  accountUsername?: string;
  messageAr: string;
  error?: string;
}

export function isTrustedInstagramOAuthOrigin(origin: string): boolean {
  return typeof window !== 'undefined' && origin === window.location.origin;
}

export async function fetchInstagramOAuthStatus(): Promise<InstagramOAuthStatusPayload> {
  const response = await fetch('/api/instagram/oauth/status', {
    credentials: 'include',
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error('تعذر جلب حالة ربط حساب إنستغرام.');
  }
  return (await response.json()) as InstagramOAuthStatusPayload;
}

export async function requestInstagramOAuthUrl(options?: {
  switchAccount?: boolean;
}): Promise<{ ok: true; url: string; redirectUri: string } | { ok: false; messageAr: string }> {
  const qs = options?.switchAccount ? '?switch=1' : '';
  const response = await fetch(`/api/instagram/oauth/url${qs}`, {
    credentials: 'include',
    cache: 'no-store',
  });
  const data = (await response.json().catch(() => null)) as {
    url?: string;
    redirectUri?: string;
    messageAr?: string;
  } | null;

  if (!response.ok || !data?.url) {
    return {
      ok: false,
      messageAr:
        data?.messageAr ||
        'تعذر تجهيز رابط تسجيل الدخول الرسمي عبر Instagram OAuth.',
    };
  }
  return {
    ok: true,
    url: data.url,
    redirectUri: data.redirectUri || '',
  };
}

export async function switchInstagramAccount(
  accountId: string
): Promise<{ ok: boolean; activeAccount?: ConnectedInstagramAccount; messageAr?: string }> {
  const response = await fetch('/api/instagram/oauth/switch', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountId }),
  });
  const data = (await response.json().catch(() => null)) as {
    ok?: boolean;
    activeAccount?: ConnectedInstagramAccount;
    messageAr?: string;
  } | null;
  if (!response.ok || !data?.ok) {
    return {
      ok: false,
      messageAr: data?.messageAr || 'تعذر التبديل إلى الحساب المحدد.',
    };
  }
  return { ok: true, activeAccount: data.activeAccount };
}

export async function disconnectInstagramAccount(
  accountId?: string
): Promise<{ ok: boolean; remainingCount?: number }> {
  const response = await fetch('/api/instagram/oauth/disconnect', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(accountId ? { accountId } : {}),
  });
  if (!response.ok) {
    return { ok: false };
  }
  const data = (await response.json().catch(() => null)) as {
    ok?: boolean;
    remainingCount?: number;
  } | null;
  return {
    ok: Boolean(data?.ok),
    remainingCount: data?.remainingCount,
  };
}

export async function publishInstagramMedia(payload: {
  approved: true;
  accountId?: string;
  mediaType: 'reel' | 'image';
  mediaUrl: string;
  caption: string;
}): Promise<InstagramPublishResponse> {
  const response = await fetch('/api/instagram/publish', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await response.json().catch(() => null)) as {
    ok?: boolean;
    publishedMediaId?: string;
    accountUsername?: string;
    messageAr?: string;
    error?: string;
  } | null;
  if (!response.ok || !data?.ok) {
    return {
      ok: false,
      error: data?.error || `HTTP_${response.status}`,
      messageAr:
        data?.messageAr || 'تعذر إتمام النشر الرسمي عبر Instagram API.',
    };
  }
  return {
    ok: true,
    publishedMediaId: data.publishedMediaId,
    accountUsername: data.accountUsername,
    messageAr: data.messageAr || 'تم النشر بنجاح عبر Instagram API.',
  };
}
