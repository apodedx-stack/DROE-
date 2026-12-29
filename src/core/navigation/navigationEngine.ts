export type PrimarySectionId =
  | 'chats'
  | 'projects'
  | 'files'
  | 'studio'
  | 'agents'
  | 'research'
  | 'command';

export type NavigationScope = 'default' | 'developer';

export type ChatsSubpage = 'active' | 'pinned';
export type ProjectsSubpage = 'all' | 'new' | 'detail' | 'tasks' | 'backups';
export type FilesSubpage =
  | 'all'
  | 'images'
  | 'videos'
  | 'documents'
  | 'audio'
  | 'code'
  | 'search';
export type StudioSubpage =
  | 'images'
  | 'videos'
  | 'audio'
  | 'designs'
  | 'create'
  | 'gallery';
export type AgentsSubpage =
  | 'all'
  | 'specialists'
  | 'active'
  | 'completed'
  | 'logs'
  | 'approvals';
export type ResearchSubpage = 'web' | 'saved' | 'files' | 'reports';
export type CommandSubpage =
  | 'engines'
  | 'resources'
  | 'memory'
  | 'storage'
  | 'security'
  | 'lab'
  | 'changelog';

export type NavigationSubpage =
  | ChatsSubpage
  | ProjectsSubpage
  | FilesSubpage
  | StudioSubpage
  | AgentsSubpage
  | ResearchSubpage
  | CommandSubpage;

export interface NavigationRoute {
  scope: NavigationScope;
  section: PrimarySectionId;
  subpage: NavigationSubpage;
  projectId: string | null;
  searchQuery: string;
}

export interface SubpageDefinition<T extends string = string> {
  id: T;
  label: string;
  description: string;
  pathSegment: string;
}

export interface PrimarySectionDefinition {
  id: PrimarySectionId;
  order: number;
  label: string;
  shortLabel: string;
  description: string;
  defaultSubpage: NavigationSubpage;
  requiresDeveloperScope: boolean;
  subpages: ReadonlyArray<SubpageDefinition>;
}

export const PRIMARY_SECTIONS: ReadonlyArray<PrimarySectionDefinition> = [
  {
    id: 'chats',
    order: 1,
    label: 'المحادثات والذكاء',
    shortLabel: 'المحادثات',
    description: 'الحوار المباشر مع نماذج DROE وإدارة الجلسات والمحادثات المثبتة.',
    defaultSubpage: 'active',
    requiresDeveloperScope: false,
    subpages: [
      { id: 'active', label: 'المحادثة النشطة', description: 'مساحة الحوار الفوري.', pathSegment: '' },
      { id: 'pinned', label: 'المثبتة', description: 'المحادثات المثبتة ضمن النطاق الحالي.', pathSegment: 'pinned' },
    ],
  },
  {
    id: 'projects',
    order: 2,
    label: 'المشاريع والبناء',
    shortLabel: 'المشاريع',
    description: 'إدارة مشاريع الاستمرارية، القرارات، المهام، والنسخ الاحتياطية.',
    defaultSubpage: 'all',
    requiresDeveloperScope: false,
    subpages: [
      { id: 'all', label: 'جميع المشاريع', description: 'قائمة المشاريع النشطة والمؤرشفة.', pathSegment: '' },
      { id: 'new', label: 'إنشاء مشروع', description: 'إنشاء مشروع استمرارية جديد.', pathSegment: 'new' },
      { id: 'detail', label: 'تفاصيل المشروع', description: 'عرض وإدارة المشروع المحدد.', pathSegment: 'detail' },
      { id: 'tasks', label: 'المهام والإصدارات', description: 'تجميع المهام والقرارات والإنجازات الموثقة.', pathSegment: 'tasks' },
      { id: 'backups', label: 'النسخ الاحتياطية', description: 'تصدير واستيراد نسخة JSON محلية كاملة.', pathSegment: 'backups' },
    ],
  },
  {
    id: 'files',
    order: 3,
    label: 'الملفات والمعرفة',
    shortLabel: 'الملفات',
    description: 'مكتبة الملفات المفهرسة والبحث النصي الدلالي داخل المستندات.',
    defaultSubpage: 'all',
    requiresDeveloperScope: false,
    subpages: [
      { id: 'all', label: 'جميع الملفات', description: 'كل الأصول المفهرسة في المكتبة.', pathSegment: '' },
      { id: 'images', label: 'الصور', description: 'ملفات الصور المرفوعة والمفهرسة.', pathSegment: 'images' },
      { id: 'videos', label: 'الفيديوهات', description: 'ملفات الفيديو ضمن المكتبة.', pathSegment: 'videos' },
      { id: 'documents', label: 'المستندات', description: 'PDF وWord والجداول والنصوص.', pathSegment: 'documents' },
      { id: 'audio', label: 'الصوت', description: 'الملفات الصوتية المفهرسة.', pathSegment: 'audio' },
      { id: 'code', label: 'الأكواد', description: 'ملفات الشيفرة البرمجية النصية.', pathSegment: 'code' },
      { id: 'search', label: 'البحث داخل الملفات', description: 'بحث BM25 داخل مقاطع المستندات.', pathSegment: 'search' },
    ],
  },
  {
    id: 'studio',
    order: 4,
    label: 'استوديو الإبداع والتصنيع',
    shortLabel: 'الاستوديو',
    description: 'الصور والفيديوهات والصوت والتصاميم النصية ومعرض الأعمال الفعلية.',
    defaultSubpage: 'images',
    requiresDeveloperScope: false,
    subpages: [
      { id: 'images', label: 'الصور', description: 'معرض الصور الفعلية وحالة مزود توليد الصور.', pathSegment: 'images' },
      { id: 'videos', label: 'الفيديوهات', description: 'معرض الفيديوهات وحالة مزود الفيديو.', pathSegment: 'videos' },
      { id: 'audio', label: 'الصوت', description: 'الملفات الصوتية وحالة مزود الصوت.', pathSegment: 'audio' },
      { id: 'designs', label: 'التصاميم والمحتوى', description: 'مسودات المقالات والمنشورات والنصوص.', pathSegment: 'designs' },
      { id: 'create', label: 'إنشاء جديد', description: 'إنشاء مسودة محتوى أو تجربة توليد وسائط.', pathSegment: 'create' },
      { id: 'gallery', label: 'معرض الأعمال السابقة', description: 'عرض الأعمال المحفوظة فعلياً فقط.', pathSegment: 'gallery' },
    ],
  },
  {
    id: 'agents',
    order: 5,
    label: 'الوكلاء والتنفيذ',
    shortLabel: 'الوكلاء',
    description: 'مركز تخطيط الوكلاء والمهام وسجل التنفيذ وبوابة الموافقات المستقلة.',
    defaultSubpage: 'all',
    requiresDeveloperScope: false,
    subpages: [
      { id: 'all', label: 'جميع الوكلاء', description: 'ملخص الخطط والوكيل المتاح حالياً.', pathSegment: '' },
      { id: 'specialists', label: 'الوكلاء المتخصصون', description: 'حالة تعدد الوكلاء المتخصصين.', pathSegment: 'specialists' },
      { id: 'active', label: 'المهام الجارية', description: 'الخطط قيد التنفيذ أو بانتظار الإكمال.', pathSegment: 'active' },
      { id: 'completed', label: 'المهام المكتملة', description: 'الخطط المنفذة أو الملغاة.', pathSegment: 'completed' },
      { id: 'logs', label: 'سجل التنفيذ', description: 'سجل التدقيق الرسمي لإجراءات الوكيل.', pathSegment: 'logs' },
      { id: 'approvals', label: 'الموافقات', description: 'الخطوات التي تنتظر موافقة المستخدم الصريحة.', pathSegment: 'approvals' },
    ],
  },
  {
    id: 'research',
    order: 6,
    label: 'البحث والتحليل',
    shortLabel: 'البحث',
    description: 'بحث الويب الموثق وتحليل الملفات ومراجعة المصادر والتقارير.',
    defaultSubpage: 'web',
    requiresDeveloperScope: false,
    subpages: [
      { id: 'web', label: 'بحث الويب', description: 'بحث حي مع عرض المصادر الموثقة.', pathSegment: '' },
      { id: 'saved', label: 'الأبحاث المحفوظة', description: 'مصادر الجلسة الحالية وحالة الأرشيف.', pathSegment: 'saved' },
      { id: 'files', label: 'تحليل الملفات', description: 'رفع ملف واستخراج نصه وتحليله فوراً.', pathSegment: 'files' },
      { id: 'reports', label: 'التقارير', description: 'مركز التقارير والملخصات المهيكلة.', pathSegment: 'reports' },
    ],
  },
  {
    id: 'command',
    order: 7,
    label: 'القيادة والتحكم',
    shortLabel: 'التحكم',
    description: 'لوحة المطور المعزولة: المحركات والموارد والذاكرة والتخزين والأمان والتشخيص.',
    defaultSubpage: 'engines',
    requiresDeveloperScope: true,
    subpages: [
      { id: 'engines', label: 'المحركات والنماذج', description: 'حالة المزودين والنماذج وتخصيص التشغيل.', pathSegment: 'engines' },
      { id: 'resources', label: 'الموارد والأداء', description: 'نظرة عامة ومؤشرات الخادم الحية.', pathSegment: 'resources' },
      { id: 'memory', label: 'الذاكرة والسياق', description: 'الذاكرة طويلة المدى وإدارة الوكلاء.', pathSegment: 'memory' },
      { id: 'storage', label: 'التخزين', description: 'مسار البيانات والملفات وحالة المزامنة.', pathSegment: 'storage' },
      { id: 'security', label: 'الأمان والصلاحيات', description: 'إعدادات المطور وعزل النطاقات والصلاحيات.', pathSegment: 'security' },
      { id: 'lab', label: 'مختبر التطوير', description: 'الاختبارات والتشخيص المباشر ومحادثة المطور.', pathSegment: 'lab' },
      { id: 'changelog', label: 'سجل التغييرات', description: 'السجلات والأحداث وسجل التطوير المستمر.', pathSegment: 'changelog' },
    ],
  },
];

export const DEFAULT_NAVIGATION_ROUTE: NavigationRoute = {
  scope: 'default',
  section: 'chats',
  subpage: 'active',
  projectId: null,
  searchQuery: '',
};

const SECTION_MAP = new Map<PrimarySectionId, PrimarySectionDefinition>(
  PRIMARY_SECTIONS.map((s) => [s.id, s])
);

export function getSectionDefinition(id: PrimarySectionId): PrimarySectionDefinition {
  return SECTION_MAP.get(id) ?? PRIMARY_SECTIONS[0]!;
}

export function isValidSubpageForSection(
  section: PrimarySectionId,
  subpage: string
): subpage is NavigationSubpage {
  return getSectionDefinition(section).subpages.some((sp) => sp.id === subpage);
}

/**
 * Normalizes a route to guarantee strict isolation between `default` and `developer` scopes.
 * - Any navigation into `command` forces `scope = 'developer'`.
 * - Invalid subpages fall back to the section's default subpage.
 * - Opening `projects/detail` without a projectId falls back to `projects/all`.
 */
export function normalizeNavigationRoute(
  partial: Partial<NavigationRoute>,
  fallback: NavigationRoute = DEFAULT_NAVIGATION_ROUTE
): NavigationRoute {
  const candidateSection =
    partial.section && SECTION_MAP.has(partial.section)
      ? partial.section
      : fallback.section;
  const def = getSectionDefinition(candidateSection);

  let scope: NavigationScope =
    partial.scope === 'developer' || partial.scope === 'default'
      ? partial.scope
      : fallback.scope;

  if (def.requiresDeveloperScope) {
    scope = 'developer';
  }

  let subpage: NavigationSubpage = def.defaultSubpage;
  if (partial.subpage && isValidSubpageForSection(candidateSection, partial.subpage)) {
    subpage = partial.subpage;
  }

  const projectIdRaw =
    partial.projectId !== undefined ? partial.projectId : fallback.projectId;
  const projectId =
    typeof projectIdRaw === 'string' && projectIdRaw.trim().length > 0
      ? projectIdRaw.trim().slice(0, 128)
      : null;

  if (candidateSection === 'projects' && subpage === 'detail' && !projectId) {
    subpage = 'all';
  }

  const searchQueryRaw =
    partial.searchQuery !== undefined ? partial.searchQuery : fallback.searchQuery;
  const searchQuery =
    typeof searchQueryRaw === 'string' ? searchQueryRaw.slice(0, 300) : '';

  return {
    scope,
    section: candidateSection,
    subpage,
    projectId,
    searchQuery,
  };
}

/**
 * Serializes a NavigationRoute into a clean browser URL (pathname + query string).
 */
export function buildRouteUrl(route: NavigationRoute): string {
  const normalized = normalizeNavigationRoute(route);
  const def = getSectionDefinition(normalized.section);
  const subDef = def.subpages.find((sp) => sp.id === normalized.subpage);
  const prefix = normalized.scope === 'developer' ? '/developer' : '';

  let pathname = '/';
  if (normalized.section === 'chats') {
    if (normalized.subpage === 'pinned') {
      pathname = `${prefix}/chats/pinned`;
    } else {
      pathname = prefix ? `${prefix}/chats` : '/';
    }
  } else if (normalized.section === 'projects' && normalized.subpage === 'detail' && normalized.projectId) {
    pathname = `${prefix}/projects/${encodeURIComponent(normalized.projectId)}`;
  } else if (normalized.section === 'command') {
    const seg = subDef?.pathSegment || 'engines';
    pathname = `/developer/command/${seg}`;
  } else {
    const seg = subDef?.pathSegment ? `/${subDef.pathSegment}` : '';
    pathname = `${prefix}/${normalized.section}${seg}`;
  }

  const params = new URLSearchParams();
  if (normalized.projectId && !(normalized.section === 'projects' && normalized.subpage === 'detail')) {
    params.set('project', normalized.projectId);
  }
  if (normalized.searchQuery.trim().length > 0) {
    params.set('q', normalized.searchQuery.trim());
  }

  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/**
 * Parses a browser pathname/search/hash back into a strictly validated NavigationRoute.
 * Preserves legacy developer entry hints (`?dev=1`, `#developer`, `/developer`).
 */
export function parseRouteUrl(
  pathname: string,
  search = '',
  hash = ''
): NavigationRoute | null {
  const cleanPath = (pathname || '/').replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const projectParam = params.get('project')?.trim() || null;
  const queryParam = params.get('q') ?? '';
  const hasLegacyDevHint =
    params.get('dev') === '1' || hash.toLowerCase() === '#developer';

  const rawSegments = cleanPath
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });

  let scope: NavigationScope = hasLegacyDevHint ? 'developer' : 'default';
  let segments = rawSegments;

  if (segments[0] === 'developer') {
    scope = 'developer';
    segments = segments.slice(1);
  }

  // Root URL with no section segment
  if (segments.length === 0) {
    if (scope === 'developer') {
      return normalizeNavigationRoute({
        scope: 'developer',
        section: 'chats',
        subpage: 'active',
        projectId: projectParam,
        searchQuery: queryParam,
      });
    }
    if (projectParam || queryParam) {
      return normalizeNavigationRoute({
        scope: 'default',
        section: 'chats',
        subpage: 'active',
        projectId: projectParam,
        searchQuery: queryParam,
      });
    }
    return null;
  }

  const sectionSeg = segments[0]!;
  const subSeg = segments[1] ?? '';

  if (sectionSeg === 'chats') {
    return normalizeNavigationRoute({
      scope,
      section: 'chats',
      subpage: subSeg === 'pinned' ? 'pinned' : 'active',
      projectId: projectParam,
      searchQuery: queryParam,
    });
  }

  if (sectionSeg === 'projects') {
    if (!subSeg) {
      return normalizeNavigationRoute({
        scope,
        section: 'projects',
        subpage: 'all',
        projectId: projectParam,
        searchQuery: queryParam,
      });
    }
    if (subSeg === 'new' || subSeg === 'tasks' || subSeg === 'backups') {
      return normalizeNavigationRoute({
        scope,
        section: 'projects',
        subpage: subSeg,
        projectId: projectParam,
        searchQuery: queryParam,
      });
    }
    if (subSeg === 'detail') {
      return normalizeNavigationRoute({
        scope,
        section: 'projects',
        subpage: projectParam ? 'detail' : 'all',
        projectId: projectParam,
        searchQuery: queryParam,
      });
    }
    return normalizeNavigationRoute({
      scope,
      section: 'projects',
      subpage: 'detail',
      projectId: subSeg,
      searchQuery: queryParam,
    });
  }

  if (
    sectionSeg === 'files' ||
    sectionSeg === 'studio' ||
    sectionSeg === 'agents' ||
    sectionSeg === 'research' ||
    sectionSeg === 'command'
  ) {
    const def = getSectionDefinition(sectionSeg);
    const matchedSub =
      def.subpages.find((sp) => sp.pathSegment === subSeg || sp.id === subSeg)?.id ??
      def.defaultSubpage;
    return normalizeNavigationRoute({
      scope: def.requiresDeveloperScope ? 'developer' : scope,
      section: sectionSeg,
      subpage: matchedSub as NavigationSubpage,
      projectId: projectParam,
      searchQuery: queryParam,
    });
  }

  return null;
}

export function serializeNavigationState(route: NavigationRoute): string {
  return JSON.stringify(normalizeNavigationRoute(route));
}

export function deserializeNavigationState(raw: string | null): NavigationRoute | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<NavigationRoute>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.section !== 'string' || !SECTION_MAP.has(parsed.section as PrimarySectionId)) {
      return null;
    }
    return normalizeNavigationRoute(parsed);
  } catch {
    return null;
  }
}

export function areRoutesEqual(a: NavigationRoute, b: NavigationRoute): boolean {
  return (
    a.scope === b.scope &&
    a.section === b.section &&
    a.subpage === b.subpage &&
    a.projectId === b.projectId &&
    a.searchQuery === b.searchQuery
  );
}

export function getRouteTitle(route: NavigationRoute): string {
  const def = getSectionDefinition(route.section);
  const sub = def.subpages.find((sp) => sp.id === route.subpage);
  if (!sub || (route.section === 'chats' && route.subpage === 'active')) {
    return route.scope === 'developer' ? `${def.label} — المطور` : def.label;
  }
  return `${def.label} · ${sub.label}`;
}
