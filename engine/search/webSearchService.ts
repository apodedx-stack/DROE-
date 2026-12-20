import { DroeEngineError } from '../core/ErrorHandler.ts';
import { validateSafeServerEndpoint } from '../providers/OpenWeightHttpProvider.ts';

export interface VerifiedWebSource {
  title: string;
  url: string;
  snippet: string;
  date: string;
  sourceName: string;
  verified: true;
}

export interface WebSearchResponse {
  query: string;
  language: 'ar' | 'en';
  sources: VerifiedWebSource[];
  retrievedAt: string;
}

interface WikipediaSearchHit {
  title?: string;
  snippet?: string;
  timestamp?: string;
}

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectQueryLanguage(query: string): 'ar' | 'en' {
  return /[\u0600-\u06FF]/.test(query) ? 'ar' : 'en';
}

function isSafeExternalUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

async function fetchJsonSafe(
  url: URL | string,
  init: RequestInit = {},
  timeoutMs = 5_500
): Promise<unknown | null> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'DROE-Assistant/1.0 (+https://github.com/apodedx-stack/DROE-)',
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function searchDuckDuckGoInstant(query: string): Promise<VerifiedWebSource[]> {
  const endpoint = new URL('https://api.duckduckgo.com/');
  endpoint.searchParams.set('q', query);
  endpoint.searchParams.set('format', 'json');
  endpoint.searchParams.set('no_html', '1');
  endpoint.searchParams.set('skip_disambig', '1');

  const payload = (await fetchJsonSafe(endpoint)) as {
    Heading?: string;
    AbstractText?: string;
    AbstractURL?: string;
    AbstractSource?: string;
    RelatedTopics?: Array<{
      Text?: string;
      FirstURL?: string;
      Topics?: Array<{ Text?: string; FirstURL?: string }>;
    }>;
  } | null;

  if (!payload) return [];
  const today = new Date().toISOString().slice(0, 10);
  const out: VerifiedWebSource[] = [];

  if (payload.AbstractText && isSafeExternalUrl(payload.AbstractURL)) {
    out.push({
      title: payload.Heading?.trim() || query,
      url: payload.AbstractURL,
      snippet: stripHtmlTags(payload.AbstractText).slice(0, 320),
      date: today,
      sourceName: payload.AbstractSource?.trim()
        ? `DuckDuckGo (${payload.AbstractSource.trim()})`
        : 'DuckDuckGo Web',
      verified: true,
    });
  }

  const topics = Array.isArray(payload.RelatedTopics) ? payload.RelatedTopics : [];
  for (const item of topics) {
    if (isSafeExternalUrl(item.FirstURL) && item.Text) {
      out.push({
        title: stripHtmlTags(item.Text).slice(0, 90),
        url: item.FirstURL,
        snippet: stripHtmlTags(item.Text).slice(0, 300),
        date: today,
        sourceName: 'DuckDuckGo',
        verified: true,
      });
    } else if (Array.isArray(item.Topics)) {
      for (const nested of item.Topics) {
        if (isSafeExternalUrl(nested.FirstURL) && nested.Text) {
          out.push({
            title: stripHtmlTags(nested.Text).slice(0, 90),
            url: nested.FirstURL,
            snippet: stripHtmlTags(nested.Text).slice(0, 300),
            date: today,
            sourceName: 'DuckDuckGo',
            verified: true,
          });
        }
      }
    }
    if (out.length >= 4) break;
  }
  return out;
}

async function searchWikipedia(
  query: string,
  language: 'ar' | 'en',
  limit: number
): Promise<VerifiedWebSource[]> {
  const wikiHost = language === 'ar' ? 'ar.wikipedia.org' : 'en.wikipedia.org';
  const endpoint = new URL(`https://${wikiHost}/w/api.php`);
  endpoint.searchParams.set('action', 'query');
  endpoint.searchParams.set('list', 'search');
  endpoint.searchParams.set('srsearch', query);
  endpoint.searchParams.set('srlimit', String(limit));
  endpoint.searchParams.set('utf8', '1');
  endpoint.searchParams.set('format', 'json');

  const payload = (await fetchJsonSafe(endpoint)) as {
    query?: { search?: WikipediaSearchHit[] };
  } | null;
  const hits = Array.isArray(payload?.query?.search) ? payload.query.search : [];
  const today = new Date().toISOString().slice(0, 10);

  return hits
    .filter((hit) => typeof hit.title === 'string' && hit.title.trim().length > 0)
    .map((hit) => {
      const title = hit.title!.trim();
      const slug = encodeURIComponent(title.replace(/\s+/g, '_'));
      const snippet = stripHtmlTags(hit.snippet ?? '');
      const date =
        typeof hit.timestamp === 'string' && hit.timestamp.length >= 10
          ? hit.timestamp.slice(0, 10)
          : today;
      return {
        title,
        url: `https://${wikiHost}/wiki/${slug}`,
        snippet: snippet || title,
        date,
        sourceName: language === 'ar' ? 'ويكيبيديا العربية' : 'Wikipedia (EN)',
        verified: true,
      };
    });
}

async function searchHackerNews(query: string): Promise<VerifiedWebSource[]> {
  const endpoint = new URL('https://hn.algolia.com/api/v1/search');
  endpoint.searchParams.set('query', query);
  endpoint.searchParams.set('hitsPerPage', '3');

  const payload = (await fetchJsonSafe(endpoint)) as {
    hits?: Array<{
      title?: string;
      url?: string;
      objectID?: string;
      created_at?: string;
      story_text?: string;
    }>;
  } | null;
  const hits = Array.isArray(payload?.hits) ? payload.hits : [];
  const today = new Date().toISOString().slice(0, 10);

  return hits
    .filter((h) => typeof h.title === 'string' && h.title.trim().length > 0)
    .map((h) => {
      const url = isSafeExternalUrl(h.url)
        ? h.url
        : `https://news.ycombinator.com/item?id=${encodeURIComponent(h.objectID ?? '')}`;
      return {
        title: h.title!.trim(),
        url,
        snippet: stripHtmlTags(h.story_text || h.title!).slice(0, 260),
        date: typeof h.created_at === 'string' ? h.created_at.slice(0, 10) : today,
        sourceName: 'Hacker News',
        verified: true,
      };
    });
}

async function searchStackOverflow(query: string): Promise<VerifiedWebSource[]> {
  const endpoint = new URL('https://api.stackexchange.com/2.3/search/advanced');
  endpoint.searchParams.set('order', 'desc');
  endpoint.searchParams.set('sort', 'relevance');
  endpoint.searchParams.set('q', query);
  endpoint.searchParams.set('site', 'stackoverflow');
  endpoint.searchParams.set('pagesize', '3');

  const payload = (await fetchJsonSafe(endpoint)) as {
    items?: Array<{
      title?: string;
      link?: string;
      last_activity_date?: number;
      tags?: string[];
    }>;
  } | null;
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const today = new Date().toISOString().slice(0, 10);

  return items
    .filter((item) => item.title && isSafeExternalUrl(item.link))
    .map((item) => ({
      title: stripHtmlTags(item.title!),
      url: item.link!,
      snippet: item.tags?.length
        ? `StackOverflow (${item.tags.slice(0, 4).join(', ')})`
        : stripHtmlTags(item.title!),
      date: item.last_activity_date
        ? new Date(item.last_activity_date * 1000).toISOString().slice(0, 10)
        : today,
      sourceName: 'StackOverflow',
      verified: true,
    }));
}

async function searchGitHubRepos(query: string): Promise<VerifiedWebSource[]> {
  const endpoint = new URL('https://api.github.com/search/repositories');
  endpoint.searchParams.set('q', query);
  endpoint.searchParams.set('per_page', '2');

  const payload = (await fetchJsonSafe(endpoint)) as {
    items?: Array<{
      full_name?: string;
      html_url?: string;
      description?: string;
      updated_at?: string;
    }>;
  } | null;
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const today = new Date().toISOString().slice(0, 10);

  return items
    .filter((repo) => repo.full_name && isSafeExternalUrl(repo.html_url))
    .map((repo) => ({
      title: repo.full_name!,
      url: repo.html_url!,
      snippet: (repo.description || repo.full_name!).slice(0, 260),
      date: typeof repo.updated_at === 'string' ? repo.updated_at.slice(0, 10) : today,
      sourceName: 'GitHub',
      verified: true,
    }));
}

function validateSearchEndpoint(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === '169.254.169.254' ||
      host.startsWith('169.254.') ||
      host === 'metadata.google.internal' ||
      host === 'metadata' ||
      host === '0.0.0.0' ||
      host === '[::]'
    ) {
      return null;
    }
    // Reuse OpenWeight's private-IP/production HTTPS policy by testing origin
    if (
      !validateSafeServerEndpoint(`${parsed.origin}/v1/chat/completions`, {
        allowPrivateEndpoints: process.env.DROE_ALLOW_PRIVATE_ENDPOINTS === 'true',
      })
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function searchConfiguredSearxng(
  endpointRaw: string,
  query: string,
  limit: number
): Promise<VerifiedWebSource[]> {
  const safeBase = validateSearchEndpoint(endpointRaw);
  if (!safeBase) {
    return [];
  }
  const url = new URL(safeBase.toString());
  if (!url.pathname.endsWith('/search')) {
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/search`;
  }
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');

  const payload = (await fetchJsonSafe(url, {}, 6_500)) as {
    results?: Array<{
      title?: string;
      url?: string;
      content?: string;
      publishedDate?: string;
      engine?: string;
    }>;
  } | null;
  const results = Array.isArray(payload?.results) ? payload.results : [];
  const today = new Date().toISOString().slice(0, 10);

  return results
    .filter((item) => item.title && isSafeExternalUrl(item.url))
    .slice(0, limit)
    .map((item) => ({
      title: stripHtmlTags(item.title!),
      url: item.url!,
      snippet: stripHtmlTags(item.content || item.title!).slice(0, 320),
      date:
        typeof item.publishedDate === 'string' && item.publishedDate.length >= 10
          ? item.publishedDate.slice(0, 10)
          : today,
      sourceName: item.engine ? `SearXNG (${item.engine})` : 'SearXNG Web',
      verified: true,
    }));
}

export async function searchVerifiedWebSources(
  rawQuery: string,
  limit = 5
): Promise<WebSearchResponse> {
  const query = rawQuery.trim();
  if (!query || query.length < 2 || query.length > 240) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: 'يجب أن يكون نص البحث بين حرفين و240 حرفاً.',
      messageEn: 'Search query must contain at least 2 characters and at most 240.',
      retryable: false,
    });
  }

  const language = detectQueryLanguage(query);
  const safeLimit = Math.max(1, Math.min(8, Math.floor(limit)));
  const searchEndpoint = process.env.DROE_SEARCH_ENDPOINT?.trim();
  const searchProvider = process.env.DROE_SEARCH_PROVIDER?.trim() || 'multi-public';

  if (searchProvider === 'searxng' && searchEndpoint) {
    const searxResults = await searchConfiguredSearxng(searchEndpoint, query, safeLimit);
    if (searxResults.length > 0) {
      return {
        query,
        language,
        sources: searxResults,
        retrievedAt: new Date().toISOString(),
      };
    }
  }

  // Multi-source general public web search (zero API key required)
  const tasks: Array<Promise<VerifiedWebSource[]>> = [
    searchDuckDuckGoInstant(query),
    searchWikipedia(query, language, Math.min(3, safeLimit)),
    searchHackerNews(query),
  ];
  if (/[A-Za-z]/.test(query)) {
    tasks.push(searchStackOverflow(query), searchGitHubRepos(query));
  }

  const settled = await Promise.allSettled(tasks);
  const merged: VerifiedWebSource[] = [];
  const seenUrls = new Set<string>();

  for (const res of settled) {
    if (res.status !== 'fulfilled') continue;
    for (const item of res.value) {
      const normalizedUrl = item.url.replace(/\/+$/, '');
      if (seenUrls.has(normalizedUrl)) continue;
      seenUrls.add(normalizedUrl);
      merged.push(item);
    }
  }

  if (merged.length === 0 && settled.every((r) => r.status === 'rejected')) {
    throw new DroeEngineError({
      code: 'PROVIDER_UNAVAILABLE',
      messageAr: 'تعذر الوصول إلى خدمات البحث على الويب حالياً.',
      messageEn: 'Unable to reach web search services right now.',
      retryable: true,
    });
  }

  return {
    query,
    language,
    sources: merged.slice(0, safeLimit),
    retrievedAt: new Date().toISOString(),
  };
}
