import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_SESSIONS = 5000;
const MAX_ACCOUNTS_PER_SESSION = 25;

export const IG_STATE_COOKIE_NAME = 'ig_oauth_state_nonce';
export const IG_SESSION_COOKIE_NAME = 'ig_oauth_session';

const INSTAGRAM_AUTHORIZE_URL = 'https://www.instagram.com/oauth/authorize';
const INSTAGRAM_TOKEN_URL = 'https://api.instagram.com/oauth/access_token';
const INSTAGRAM_GRAPH_BASE = 'https://graph.instagram.com';

export const INSTAGRAM_REQUESTED_SCOPES = [
  'instagram_business_basic',
  'instagram_business_content_publish',
] as const;

interface PendingStateEntry {
  nonceHash: string;
  sessionId?: string;
  expiresAt: number;
}

export interface StoredInstagramAccount {
  id: string;
  username: string;
  accountType: string;
  profilePictureUrl?: string;
  grantedScopes: string[];
  accessToken: string;
  tokenExpiresAt?: number;
  connectedAt: number;
}

interface SessionEntry {
  accounts: Record<string, StoredInstagramAccount>;
  activeAccountId: string | null;
  expiresAt: number;
}

export interface PublicInstagramAccount {
  id: string;
  username: string;
  accountType: string;
  profilePictureUrl?: string;
  grantedScopes: string[];
  canPublish: boolean;
  connectedAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __droeIgPendingStates?: Map<string, PendingStateEntry>;
  __droeIgSessions?: Map<string, SessionEntry>;
};

const pendingStates = (globalStore.__droeIgPendingStates ??= new Map());
const sessions = (globalStore.__droeIgSessions ??= new Map());

function getCookieBaseOptions() {
  return {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/',
  };
}

function getStateCookieOptions() {
  return {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/auth/callback',
  };
}

export function getInstagramAppUrl(): string {
  const raw = (process.env['APP_URL'] || 'http://localhost:3000').trim();
  return raw.replace(/\/+$/, '');
}

export function getInstagramExpectedOrigin(): string {
  return new URL(getInstagramAppUrl()).origin;
}

export function isAllowedInstagramOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  try {
    return originHeader === getInstagramExpectedOrigin();
  } catch {
    return false;
  }
}

export function getInstagramRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getInstagramAppUrl()}${callbackPath}`;
}

export function getInstagramGraphVersion(): string {
  const raw = (process.env['INSTAGRAM_GRAPH_API_VERSION'] || 'v22.0').trim();
  return /^v\d+\.\d+$/.test(raw) ? raw : 'v22.0';
}

export function isInstagramOAuthConfigured(): boolean {
  return Boolean(
    process.env['INSTAGRAM_CLIENT_ID']?.trim() &&
      process.env['INSTAGRAM_CLIENT_SECRET']?.trim()
  );
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  const parts = header.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createInstagramOAuthState(existingSessionId?: string): {
  state: string;
  nonce: string;
} {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    sessionId: existingSessionId,
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeInstagramOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): { valid: boolean; sessionId?: string } {
  if (!incomingState || !cookieNonce) return { valid: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false };
  pendingStates.delete(incomingState); // Single-use
  if (entry.expiresAt <= Date.now()) return { valid: false };

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  const valid =
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf);
  return valid ? { valid: true, sessionId: entry.sessionId } : { valid: false };
}

function pruneSessions(now: number): void {
  for (const [key, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
}

function getSession(sessionId: string | undefined): SessionEntry | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return entry;
}

function saveAccountInSession(
  existingSessionId: string | undefined,
  account: StoredInstagramAccount
): string {
  const now = Date.now();
  pruneSessions(now);
  const existing = getSession(existingSessionId);
  const sessionId =
    existing && existingSessionId
      ? existingSessionId
      : crypto.randomBytes(32).toString('hex');

  const accounts: Record<string, StoredInstagramAccount> = existing
    ? { ...existing.accounts }
    : {};
  const existingKeys = Object.keys(accounts);
  if (!(account.id in accounts) && existingKeys.length >= MAX_ACCOUNTS_PER_SESSION) {
    const oldest = existingKeys
      .map((k) => accounts[k]!)
      .sort((a, b) => a.connectedAt - b.connectedAt)[0];
    if (oldest) delete accounts[oldest.id];
  }
  accounts[account.id] = account;

  sessions.set(sessionId, {
    accounts,
    activeAccountId: account.id,
    expiresAt: now + SESSION_TTL_MS,
  });
  return sessionId;
}

function toPublicAccount(acc: StoredInstagramAccount): PublicInstagramAccount {
  return {
    id: acc.id,
    username: acc.username,
    accountType: acc.accountType,
    ...(acc.profilePictureUrl ? { profilePictureUrl: acc.profilePictureUrl } : {}),
    grantedScopes: [...acc.grantedScopes],
    canPublish:
      acc.grantedScopes.includes('instagram_business_content_publish') ||
      acc.grantedScopes.includes('instagram_content_publish'),
    connectedAt: acc.connectedAt,
  };
}

function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'تعذر ربط حساب إنستغرام.' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'تم ربط حساب إنستغرام بنجاح. ستُغلق هذه النافذة تلقائياً.'
    : 'تعذر إتمام ربط حساب إنستغرام. يمكنك إغلاق هذه النافذة والمحاولة مرة أخرى.';

  return `<!doctype html>
<html lang="ar" dir="rtl">
  <head><meta charset="utf-8" /><title>Instagram OAuth</title></head>
  <body style="font-family:system-ui,sans-serif;padding:24px;text-align:center;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/instagram';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}

function parseScopesFromTokenResponse(raw: unknown): string[] {
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (Array.isArray(raw)) {
    return raw.filter((s): s is string => typeof s === 'string' && s.trim().length > 0);
  }
  return [...INSTAGRAM_REQUESTED_SCOPES];
}

async function waitForIgMediaContainer(
  version: string,
  containerId: string,
  accessToken: string
): Promise<{ ok: boolean; statusCode: string; error?: string }> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const statusUrl = `${INSTAGRAM_GRAPH_BASE}/${version}/${encodeURIComponent(containerId)}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`;
    const resp = await fetch(statusUrl, { signal: AbortSignal.timeout(15_000) });
    const data = (await resp.json().catch(() => null)) as {
      status_code?: string;
      status?: string;
      error?: { message?: string };
    } | null;

    if (!resp.ok) {
      return {
        ok: false,
        statusCode: 'ERROR',
        error: data?.error?.message || `HTTP ${resp.status}`,
      };
    }

    const code = (data?.status_code || 'FINISHED').toUpperCase();
    if (code === 'FINISHED' || code === 'PUBLISHED') {
      return { ok: true, statusCode: code };
    }
    if (code === 'ERROR' || code === 'EXPIRED') {
      return {
        ok: false,
        statusCode: code,
        error: data?.status || `Instagram media container status: ${code}`,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return {
    ok: false,
    statusCode: 'IN_PROGRESS',
    error: 'لا يزال الفيديو قيد المعالجة لدى إنستغرام؛ حاول التحقق بعد قليل.',
  };
}

function isValidPublicHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function mountInstagramOAuthRoutes(app: Express): void {
  // 1. OAuth & connected accounts status (NEVER exposes tokens)
  app.get('/api/instagram/oauth/status', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const cookies = parseCookieHeader(req.headers.cookie);
    const sid = cookies[IG_SESSION_COOKIE_NAME];
    const session = getSession(sid);
    const accounts = session
      ? Object.values(session.accounts)
          .sort((a, b) => b.connectedAt - a.connectedAt)
          .map(toPublicAccount)
      : [];
    const activeAccount =
      session?.activeAccountId && session.accounts[session.activeAccountId]
        ? toPublicAccount(session.accounts[session.activeAccountId]!)
        : accounts[0] ?? null;

    const configured = isInstagramOAuthConfigured();
    const redirectUri = getInstagramRedirectUri('/auth/callback');

    res.json({
      configured,
      connected: Boolean(activeAccount),
      redirectUri,
      requestedScopes: [...INSTAGRAM_REQUESTED_SCOPES],
      activeAccountId: activeAccount?.id ?? null,
      activeAccount,
      accounts,
      capabilities: {
        oauthConnect: configured,
        directPublish: Boolean(activeAccount?.canPublish),
        scheduledAutoPublish: false,
        audienceInsights: false,
        noteAr: !configured
          ? 'لم يتم ضبط بيانات اعتماد تطبيق Instagram OAuth (INSTAGRAM_CLIENT_ID / INSTAGRAM_CLIENT_SECRET) في إعدادات الخادم بعد.'
          : !activeAccount
            ? 'الربط الرسمي جاهز؛ اضغط «ربط حساب Instagram عبر OAuth» لتسجيل الدخول بأمان دون إدخال كلمة المرور.'
            : activeAccount.canPublish
              ? 'الحساب مرتبط بصلاحية النشر الرسمي عبر Instagram API؛ النشر المباشر يتطلب رابط وسائط HTTPS عام وموافقتك الصريحة.'
              : 'الحساب مرتبط للقراءة الأساسية فقط؛ صلاحية النشر المباشر (instagram_business_content_publish) غير مفعلة لهذا الحساب.',
      },
    });
  });

  // 2. Mint CSRF state + browser-bound nonce cookie and return provider authorization URL
  app.get('/api/instagram/oauth/url', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const clientId = process.env['INSTAGRAM_CLIENT_ID']?.trim();
    const clientSecret = process.env['INSTAGRAM_CLIENT_SECRET']?.trim();
    if (!clientId || !clientSecret) {
      res.status(400).json({
        error: 'OAUTH_NOT_CONFIGURED',
        messageAr:
          'لم يتم ضبط مفاتيح تطبيق إنستغرام الرسمية (INSTAGRAM_CLIENT_ID و INSTAGRAM_CLIENT_SECRET) في الأسرار (Settings > Secrets). يمكنك متابعة إعداد الأفكار والسيناريوهات محلياً حتى إضافتها.',
        redirectUri: getInstagramRedirectUri('/auth/callback'),
      });
      return;
    }

    const cookies = parseCookieHeader(req.headers.cookie);
    const existingSid = cookies[IG_SESSION_COOKIE_NAME];
    const { state, nonce } = createInstagramOAuthState(
      getSession(existingSid) ? existingSid : undefined
    );

    res.cookie(IG_STATE_COOKIE_NAME, nonce, {
      ...getStateCookieOptions(),
      maxAge: STATE_TTL_MS,
    });

    const params = new URLSearchParams({
      enable_fb_login: '0',
      force_authentication: req.query['switch'] === '1' ? '1' : '0',
      client_id: clientId,
      redirect_uri: getInstagramRedirectUri('/auth/callback'),
      response_type: 'code',
      scope: INSTAGRAM_REQUESTED_SCOPES.join(','),
      state,
    });

    res.json({
      url: `${INSTAGRAM_AUTHORIZE_URL}?${params.toString()}`,
      redirectUri: getInstagramRedirectUri('/auth/callback'),
    });
  });

  // 3. OAuth callback handler — register BOTH /auth/callback and /auth/callback/
  app.get(['/auth/callback', '/auth/callback/'], async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const errorReason =
      typeof req.query['error_description'] === 'string'
        ? req.query['error_description']
        : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;

    const cookies = parseCookieHeader(req.headers.cookie);
    const stateNonce = cookies[IG_STATE_COOKIE_NAME];

    res.clearCookie(IG_STATE_COOKIE_NAME, getStateCookieOptions());

    const stateCheck = consumeInstagramOAuthState(state, stateNonce);
    if (error || !code || !stateCheck.valid) {
      res
        .status(400)
        .type('html')
        .send(
          renderOAuthCallbackHtml(
            false,
            errorReason || error || 'فشل التحقق من حالة الأمان (OAuth state).'
          )
        );
      return;
    }

    const clientId = process.env['INSTAGRAM_CLIENT_ID']?.trim() || '';
    const clientSecret = process.env['INSTAGRAM_CLIENT_SECRET']?.trim() || '';
    if (!clientId || !clientSecret) {
      res
        .status(500)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'إعدادات Instagram OAuth غير مكتملة على الخادم.'));
      return;
    }

    try {
      const cleanCode = code.replace(/#_$/, '');
      const tokenResp = await fetch(INSTAGRAM_TOKEN_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'authorization_code',
          redirect_uri: getInstagramRedirectUri('/auth/callback'),
          code: cleanCode,
        }),
        signal: AbortSignal.timeout(15_000),
      });

      const tokenData = (await tokenResp.json().catch(() => null)) as {
        access_token?: string;
        user_id?: string | number;
        permissions?: string[] | string;
        error_message?: string;
        error?: string;
      } | null;

      if (!tokenResp.ok || !tokenData?.access_token) {
        throw new Error(
          tokenData?.error_message || tokenData?.error || 'Token exchange failed'
        );
      }

      let activeAccessToken = tokenData.access_token;
      let tokenExpiresAt: number | undefined;
      const grantedScopes = parseScopesFromTokenResponse(tokenData.permissions);

      // Exchange for long-lived token when supported (best-effort)
      try {
        const llParams = new URLSearchParams({
          grant_type: 'ig_exchange_token',
          client_secret: clientSecret,
          access_token: activeAccessToken,
        });
        const llResp = await fetch(
          `${INSTAGRAM_GRAPH_BASE}/access_token?${llParams.toString()}`,
          { signal: AbortSignal.timeout(10_000) }
        );
        if (llResp.ok) {
          const llData = (await llResp.json().catch(() => null)) as {
            access_token?: string;
            expires_in?: number;
          } | null;
          if (llData?.access_token) {
            activeAccessToken = llData.access_token;
            if (typeof llData.expires_in === 'number') {
              tokenExpiresAt = Date.now() + llData.expires_in * 1000;
            }
          }
        }
      } catch {
        // Keep short-lived token if exchange is unavailable
      }

      // Fetch authorized Instagram account profile
      const profileUrl = `${INSTAGRAM_GRAPH_BASE}/me?fields=user_id,username,account_type,profile_picture_url&access_token=${encodeURIComponent(activeAccessToken)}`;
      const profileResp = await fetch(profileUrl, {
        signal: AbortSignal.timeout(12_000),
      });
      const profileData = (await profileResp.json().catch(() => null)) as {
        id?: string;
        user_id?: string;
        username?: string;
        account_type?: string;
        profile_picture_url?: string;
      } | null;

      const resolvedId = String(
        profileData?.user_id || profileData?.id || tokenData.user_id || ''
      ).trim();
      if (!resolvedId) {
        throw new Error('Could not resolve Instagram account ID');
      }

      const account: StoredInstagramAccount = {
        id: resolvedId,
        username: profileData?.username || `ig_${resolvedId.slice(-6)}`,
        accountType: profileData?.account_type || 'BUSINESS',
        ...(profileData?.profile_picture_url
          ? { profilePictureUrl: profileData.profile_picture_url }
          : {}),
        grantedScopes,
        accessToken: activeAccessToken,
        tokenExpiresAt,
        connectedAt: Date.now(),
      };

      const sessionId = saveAccountInSession(
        stateCheck.sessionId || cookies[IG_SESSION_COOKIE_NAME],
        account
      );

      res.cookie(IG_SESSION_COOKIE_NAME, sessionId, {
        ...getCookieBaseOptions(),
        maxAge: SESSION_TTL_MS,
      });
      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      console.error('[Instagram OAuth callback error]', err instanceof Error ? err.message : 'unknown');
      // Avoid 502/503/504 because AI Studio Nginx intercepts them with warmup.html
      res
        .status(500)
        .type('html')
        .send(
          renderOAuthCallbackHtml(
            false,
            'تعذر تبادل رمز التحقق مع خوادم إنستغرام الرسمية.'
          )
        );
    }
  });

  // 4. Switch active connected Instagram account (Origin-checked mutation)
  app.post('/api/instagram/oauth/switch', (req: Request, res: Response) => {
    if (!isAllowedInstagramOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const body = req.body as { accountId?: unknown } | undefined;
    const accountId = typeof body?.accountId === 'string' ? body.accountId.trim() : '';
    const cookies = parseCookieHeader(req.headers.cookie);
    const session = getSession(cookies[IG_SESSION_COOKIE_NAME]);
    if (!session || !accountId || !session.accounts[accountId]) {
      res.status(404).json({
        error: 'ACCOUNT_NOT_FOUND',
        messageAr: 'الحساب المطلوب غير متصل في الجلسة الحالية.',
      });
      return;
    }
    session.activeAccountId = accountId;
    res.json({
      ok: true,
      activeAccountId: accountId,
      activeAccount: toPublicAccount(session.accounts[accountId]!),
    });
  });

  // 5. Disconnect one connected account or all accounts (Origin-checked mutation)
  app.post('/api/instagram/oauth/disconnect', (req: Request, res: Response) => {
    if (!isAllowedInstagramOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const body = req.body as { accountId?: unknown } | undefined;
    const targetAccountId =
      typeof body?.accountId === 'string' ? body.accountId.trim() : '';
    const cookies = parseCookieHeader(req.headers.cookie);
    const sid = cookies[IG_SESSION_COOKIE_NAME];
    const session = getSession(sid);

    if (!session || !sid) {
      res.clearCookie(IG_SESSION_COOKIE_NAME, getCookieBaseOptions());
      res.json({ ok: true, remainingCount: 0 });
      return;
    }

    if (targetAccountId && session.accounts[targetAccountId]) {
      delete session.accounts[targetAccountId];
      const remainingIds = Object.keys(session.accounts);
      if (remainingIds.length === 0) {
        sessions.delete(sid);
        res.clearCookie(IG_SESSION_COOKIE_NAME, getCookieBaseOptions());
        res.json({ ok: true, remainingCount: 0, activeAccountId: null });
        return;
      }
      if (session.activeAccountId === targetAccountId) {
        session.activeAccountId = remainingIds[0] ?? null;
      }
      res.json({
        ok: true,
        remainingCount: remainingIds.length,
        activeAccountId: session.activeAccountId,
      });
      return;
    }

    sessions.delete(sid);
    res.clearCookie(IG_SESSION_COOKIE_NAME, getCookieBaseOptions());
    res.json({ ok: true, remainingCount: 0, activeAccountId: null });
  });

  // 6. Real official Instagram Graph API publish endpoint (explicit approval mandatory!)
  app.post('/api/instagram/publish', async (req: Request, res: Response) => {
    if (!isAllowedInstagramOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
    const body = (req.body ?? {}) as {
      approved?: unknown;
      accountId?: unknown;
      mediaType?: unknown;
      mediaUrl?: unknown;
      caption?: unknown;
      scheduledPublishTime?: unknown;
    };

    if (body.approved !== true) {
      res.status(400).json({
        error: 'APPROVAL_REQUIRED',
        messageAr: 'يجب تأكيد موافقتك الصريحة قبل تنفيذ أي عملية نشر خارجي.',
      });
      return;
    }

    const cookies = parseCookieHeader(req.headers.cookie);
    const session = getSession(cookies[IG_SESSION_COOKIE_NAME]);
    if (!session) {
      res.status(401).json({
        error: 'NOT_CONNECTED',
        messageAr:
          'لا يوجد حساب إنستغرام متصل عبر OAuth حالياً. اربط حسابك الرسمي أولاً أو صدّر الحزمة للنشر اليدوي.',
      });
      return;
    }

    const requestedAccountId =
      typeof body.accountId === 'string' && body.accountId.trim()
        ? body.accountId.trim()
        : session.activeAccountId ?? '';
    const account = requestedAccountId ? session.accounts[requestedAccountId] : undefined;
    if (!account) {
      res.status(404).json({
        error: 'ACCOUNT_NOT_FOUND',
        messageAr: 'الحساب المحدد غير متصل في الجلسة الحالية.',
      });
      return;
    }

    const canPublish =
      account.grantedScopes.includes('instagram_business_content_publish') ||
      account.grantedScopes.includes('instagram_content_publish');
    if (!canPublish) {
      res.status(403).json({
        error: 'MISSING_PUBLISH_SCOPE',
        messageAr:
          'الحساب المتصل لا يمتلك صلاحية النشر المباشر (instagram_business_content_publish). يمكنك تصدير الحزمة للنشر اليدوي.',
      });
      return;
    }

    const mediaUrl = typeof body.mediaUrl === 'string' ? body.mediaUrl.trim() : '';
    if (!mediaUrl || !isValidPublicHttpsUrl(mediaUrl)) {
      res.status(400).json({
        error: 'PUBLIC_MEDIA_URL_REQUIRED',
        messageAr:
          'يتطلب Instagram API رابط وسائط HTTPS عاماً وقابلاً للوصول لنشر الفيديو أو الصورة مباشرة. استخدم خيار التصدير اليدوي أو اربط مزود تخزين/توليد فيديو يعيد رابطاً عاماً.',
      });
      return;
    }

    const caption = typeof body.caption === 'string' ? body.caption.trim() : '';
    const mediaType = body.mediaType === 'image' ? 'image' : 'reel';
    const version = getInstagramGraphVersion();

    try {
      const containerParams = new URLSearchParams({
        caption,
        access_token: account.accessToken,
      });
      if (mediaType === 'image') {
        containerParams.set('image_url', mediaUrl);
      } else {
        containerParams.set('media_type', 'REELS');
        containerParams.set('video_url', mediaUrl);
      }

      const createResp = await fetch(
        `${INSTAGRAM_GRAPH_BASE}/${version}/${encodeURIComponent(account.id)}/media`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: containerParams,
          signal: AbortSignal.timeout(20_000),
        }
      );

      const createData = (await createResp.json().catch(() => null)) as {
        id?: string;
        error?: { message?: string };
      } | null;

      if (!createResp.ok || !createData?.id) {
        res.status(400).json({
          error: 'CONTAINER_CREATE_FAILED',
          messageAr:
            createData?.error?.message ||
            'رفض Instagram API إنشاء حاوية الوسائط للنشر.',
        });
        return;
      }

      if (mediaType === 'reel') {
        const statusCheck = await waitForIgMediaContainer(
          version,
          createData.id,
          account.accessToken
        );
        if (!statusCheck.ok) {
          res.status(409).json({
            error: 'CONTAINER_NOT_READY',
            containerId: createData.id,
            messageAr:
              statusCheck.error ||
              'لم يكتمل تجهيز الفيديو على خوادم إنستغرام بعد.',
          });
          return;
        }
      }

      const publishParams = new URLSearchParams({
        creation_id: createData.id,
        access_token: account.accessToken,
      });
      const publishResp = await fetch(
        `${INSTAGRAM_GRAPH_BASE}/${version}/${encodeURIComponent(account.id)}/media_publish`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: publishParams,
          signal: AbortSignal.timeout(20_000),
        }
      );

      const publishData = (await publishResp.json().catch(() => null)) as {
        id?: string;
        error?: { message?: string };
      } | null;

      if (!publishResp.ok || !publishData?.id) {
        res.status(400).json({
          error: 'PUBLISH_FAILED',
          messageAr:
            publishData?.error?.message ||
            'تعذر إتمام النشر النهائي عبر Instagram API.',
        });
        return;
      }

      res.json({
        ok: true,
        publishedMediaId: publishData.id,
        accountUsername: account.username,
        messageAr: `تم نشر المحتوى رسمياً عبر حساب @${account.username} (المعرف: ${publishData.id}).`,
      });
    } catch (err) {
      res.status(500).json({
        error: 'INSTAGRAM_API_ERROR',
        messageAr:
          err instanceof Error
            ? `حدث خطأ أثناء الاتصال بـ Instagram API: ${err.message}`
            : 'تعذر الاتصال بخوادم إنستغرام الرسمية.',
      });
    }
  });
}
