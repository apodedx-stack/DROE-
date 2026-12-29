import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeArabicAndEnglish,
  tokenizeBilingual,
} from '../../context/ChunkIndexer.ts';

export const SKIP_WORKSPACE_DIRS = new Set([
  'node_modules',
  'dist',
  '.git',
  '.droe-data',
  '.restore-points',
  '__pycache__',
  '.pytest_cache',
  '.venv',
  'venv',
  '.gradle',
  'build',
]);

export const FORBIDDEN_WORKSPACE_FILE_PATTERNS: ReadonlyArray<RegExp> = [
  /^\.env($|\.)/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.jks$/i,
  /\.keystore$/i,
  /id_rsa/i,
  /id_ed25519/i,
  /credentials\.json$/i,
  /service[-_]?account.*\.json$/i,
  /secrets?\./i,
  /\.npmrc$/i,
  /\.netrc$/i,
];

export const INLINE_SECRET_SCRUB_REGEX =
  /\b(AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{20,}|gsk_[0-9A-Za-z]{20,}|ghp_[0-9A-Za-z]{20,}|github_pat_[0-9A-Za-z_]{20,}|xox[baprs]-[0-9A-Za-z-]{10,}|Bearer\s+[0-9A-Za-z._~+/-]{12,})\b/g;

const PRIVATE_KEY_BLOCK_REGEX =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const SECRET_ASSIGNMENT_REGEX =
  /((?:API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY|CLIENT_SECRET)\s*[:=]\s*['"]?)([^\s'"`,;}{]{8,})/gi;

export function scrubSensitiveText(raw: string): string {
  return raw
    .replace(PRIVATE_KEY_BLOCK_REGEX, '[REDACTED_PRIVATE_KEY]')
    .replace(INLINE_SECRET_SCRUB_REGEX, '[REDACTED]')
    .replace(SECRET_ASSIGNMENT_REGEX, (match, prefix: string, value: string) => {
      // Preserve env var references like process.env.FOO and placeholders
      if (
        value.startsWith('process.env') ||
        value.startsWith('import.meta') ||
        value === '[REDACTED]' ||
        value === 'undefined' ||
        value === 'null' ||
        value.includes('<') ||
        value.includes('>')
      ) {
        return match;
      }
      return `${prefix}[REDACTED]`;
    });
}

export function isForbiddenRelativePath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  for (const seg of segments) {
    if (SKIP_WORKSPACE_DIRS.has(seg)) return true;
    if (FORBIDDEN_WORKSPACE_FILE_PATTERNS.some((re) => re.test(seg))) return true;
  }
  return false;
}

/**
 * Strictly confines any relative path to `rootRealPath`, blocking traversal (`..`),
 * absolute paths, null bytes, symlinks escaping the root, and forbidden/secret paths.
 */
export function resolveConfinedWorkspacePath(
  rootRealPath: string,
  relativeInput: string
): string {
  const trimmed = relativeInput.trim();
  if (!trimmed || trimmed === '.') return rootRealPath;
  if (trimmed.includes('\0')) {
    throw new Error('Invalid null byte in path.');
  }
  if (path.isAbsolute(trimmed)) {
    throw new Error('Absolute paths are not allowed; provide a path relative to project root.');
  }
  if (isForbiddenRelativePath(trimmed)) {
    throw new Error('Access to sensitive or excluded path is blocked.');
  }

  const candidate = path.resolve(rootRealPath, trimmed);
  if (candidate !== rootRealPath && !candidate.startsWith(rootRealPath + path.sep)) {
    throw new Error('Path escaped workspace root.');
  }
  const realCandidate = fs.realpathSync(candidate);
  if (realCandidate !== rootRealPath && !realCandidate.startsWith(rootRealPath + path.sep)) {
    throw new Error('Symlink escaped workspace root.');
  }
  const relCheck = path.relative(rootRealPath, realCandidate);
  if (relCheck && isForbiddenRelativePath(relCheck)) {
    throw new Error('Resolved path targets a sensitive or excluded file.');
  }
  return realCandidate;
}

export type ProjectFileCategory =
  | 'engine'
  | 'selfdev'
  | 'worker'
  | 'frontend'
  | 'test'
  | 'config'
  | 'docs'
  | 'mobile'
  | 'other';

export interface IndexedProjectFile {
  path: string;
  ext: string;
  category: ProjectFileCategory;
  sizeBytes: number;
  lineCount: number;
  exports: string[];
  imports: string[];
  runtimeRawImports: string[];
  typeOnlyRawImports: string[];
  resolvedDeps: string[];
  runtimeDeps: string[];
  typeOnlyDeps: string[];
  expressRoutes: string[];
  isReactComponent: boolean;
}

export interface ProjectOverviewSnapshot {
  indexedAt: string;
  totalFiles: number;
  totalLines: number;
  byCategory: Record<ProjectFileCategory, number>;
  entryPoints: string[];
  expressRoutes: Array<{ file: string; route: string }>;
  reactPages: string[];
  workerModules: string[];
  testFiles: string[];
  dependencyHubs: Array<{
    path: string;
    importedByCount: number;
    runtimeImportedByCount: number;
    typeOnlyImportedByCount: number;
    importsCount: number;
  }>;
  truncated: boolean;
}

export interface CodeSearchHit {
  path: string;
  category: ProjectFileCategory;
  score: number;
  inPreferredScope?: boolean;
  matches: Array<{ line: number; text: string }>;
  exports: string[];
}

export type DependencyEdgeKind = 'runtime' | 'type_only';

export interface TransitiveDependencyNode {
  path: string;
  category: ProjectFileCategory;
  depth: number;
  relation: DependencyEdgeKind;
  via: string;
}

export interface DependencyCycleRecord {
  from: string;
  to: string;
  edgeKind: DependencyEdgeKind;
  path: string[];
}

export interface FileDependencyImpactSummary {
  directRuntimeDependentsCount: number;
  directTypeOnlyDependentsCount: number;
  indirectRuntimeDependentsCount: number;
  indirectTypeOnlyOnlyDependentsCount: number;
  totalAffectedDependentsCount: number;
  affectedCategories: Partial<Record<ProjectFileCategory, number>>;
  affectedTestFiles: string[];
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
}

export interface FileDependencyReport {
  path: string;
  category: ProjectFileCategory;
  lineCount: number;
  exports: string[];
  rawImports: string[];
  imports: string[];
  runtimeImports: string[];
  typeOnlyImports: string[];
  importedBy: string[];
  importedByRuntime: string[];
  importedByTypeOnly: string[];
  directCycles: Array<{ path: string; outgoingKind: DependencyEdgeKind; incomingKind: DependencyEdgeKind }>;
  transitive: {
    maxDepth: number;
    truncated: boolean;
    imports: TransitiveDependencyNode[];
    importedBy: TransitiveDependencyNode[];
    runtimeImportedBy: string[];
    typeOnlyOnlyImportedBy: string[];
    cyclesDetected: DependencyCycleRecord[];
    impactSummary: FileDependencyImpactSummary;
  };
  expressRoutes: string[];
}

export interface InferredTaskScope {
  explicitPaths: string[];
  preferredSubpaths: string[];
  preferredCategories: ProjectFileCategory[];
  matchedDomainIds: string[];
  competingSubpaths: string[];
  strict: boolean;
  reasonAr: string;
}

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.json',
  '.md',
  '.yaml',
  '.yml',
  '.toml',
  '.txt',
  '.css',
  '.html',
  '.sh',
]);

const MAX_INDEX_FILES = 600;
const MAX_FILE_SIZE_BYTES = 400_000;
const INDEX_CACHE_TTL_MS = 15_000;

function classifyCategory(relPath: string): ProjectFileCategory {
  const norm = relPath.replace(/\\/g, '/');
  if (/(^|\/)(__tests__|tests)\//.test(norm) || /\.(test|spec)\.(ts|tsx|js|jsx|py)$/.test(norm)) {
    return 'test';
  }
  if (norm.startsWith('engine/selfdev/')) return 'selfdev';
  if (norm.startsWith('engine/')) return 'engine';
  if (norm.startsWith('droe-training-worker/')) return 'worker';
  if (norm.startsWith('src/')) return 'frontend';
  if (norm.startsWith('android/') || norm.startsWith('ios/')) return 'mobile';
  if (norm.endsWith('.md')) return 'docs';
  if (
    norm === 'package.json' ||
    norm === 'server.ts' ||
    norm.endsWith('config.ts') ||
    norm.endsWith('config.json') ||
    norm.endsWith('config.js') ||
    norm.endsWith('.yaml') ||
    norm.endsWith('.yml')
  ) {
    return 'config';
  }
  return 'other';
}

function extractTsExports(content: string): string[] {
  const found = new Set<string>();
  const re =
    /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|interface|type|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (m[1]) found.add(m[1]);
  }
  return Array.from(found).slice(0, 40);
}

function extractPythonExports(content: string): string[] {
  const found = new Set<string>();
  const re = /^(?:async\s+)?(?:def|class)\s+([A-Za-z][A-Za-z0-9_]*)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (m[1]) found.add(m[1]);
  }
  return Array.from(found).slice(0, 40);
}

/**
 * Removes JS/TS single-line and block comments while preserving string literals
 * so commented-out imports never pollute dependency graphs and URLs stay intact.
 */
function stripJsCommentsPreservingStrings(source: string): string {
  let out = '';
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i]!;
    const next = source[i + 1];

    // Single, double, or template string literals
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const cur = source[i]!;
        out += cur;
        if (cur === '\\' && i + 1 < len) {
          out += source[i + 1]!;
          i += 2;
          continue;
        }
        i += 1;
        if (cur === quote) break;
      }
      continue;
    }

    // Line comment
    if (ch === '/' && next === '/') {
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
}

interface ExtractedImportsResult {
  all: string[];
  runtime: string[];
  typeOnly: string[];
}

/**
 * Determines whether a JS/TS named-import brace list is strictly type-only
 * (e.g., `{ type Foo, type Bar }`).
 */
function areAllNamedSpecifiersTypeOnly(clause: string): boolean {
  const trimmed = clause.trim();
  const braceMatch = /^\{([\s\S]*)\}$/.exec(trimmed);
  if (!braceMatch) return false;
  const inner = braceMatch[1]!.trim();
  if (!inner) return false;
  const parts = inner
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) => /^type\s+[A-Za-z_$]/.test(part));
}

function extractTypedImports(content: string, ext: string): ExtractedImportsResult {
  const runtimeSet = new Set<string>();
  const typeOnlySet = new Set<string>();

  if (ext === '.py') {
    const pyFrom = /^\s*from\s+(\.{0,3}[A-Za-z0-9_.]*)\s+import/gm;
    const pyImp = /^\s*import\s+([A-Za-z0-9_.,\s]+)/gm;
    let m: RegExpExecArray | null;
    while ((m = pyFrom.exec(content)) !== null) {
      if (m[1]) runtimeSet.add(m[1].trim());
    }
    while ((m = pyImp.exec(content)) !== null) {
      for (const part of m[1].split(',')) {
        const clean = part.trim().split(/\s+as\s+/)[0]?.trim();
        if (clean) runtimeSet.add(clean);
      }
    }
  } else {
    const clean = stripJsCommentsPreservingStrings(content);

    // Full import / export ... from '...' statements (including multiline)
    const stmtRe =
      /(?:^|[;\n])\s*(import|export)\s+(type\s+)?([^;'"\n]*(?:\{[\s\S]*?\}[^;'"\n]*)?from\s+)?['"]([^'"]+)['"]/g;
    let m: RegExpExecArray | null;
    while ((m = stmtRe.exec(clean)) !== null) {
      const keyword = m[1];
      const hasTopLevelType = Boolean(m[2]);
      const middle = (m[3] ?? '').trim();
      const spec = m[4]?.trim();
      if (!spec) continue;

      if (keyword === 'export' && !middle.includes('from')) {
        continue;
      }

      if (hasTopLevelType) {
        typeOnlySet.add(spec);
        continue;
      }

      if (middle) {
        const clause = middle.replace(/\s+from$/, '').trim();
        // Pure `{ type A, type B }` with no default/namespace import is type-only
        if (areAllNamedSpecifiersTypeOnly(clause)) {
          typeOnlySet.add(spec);
          continue;
        }
      }

      runtimeSet.add(spec);
    }

    // Dynamic import('...') is always a runtime edge
    const dynRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    while ((m = dynRe.exec(clean)) !== null) {
      if (m[1]) runtimeSet.add(m[1].trim());
    }

    // CommonJS require('...') is runtime
    const reqRe = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    while ((m = reqRe.exec(clean)) !== null) {
      if (m[1]) runtimeSet.add(m[1].trim());
    }
  }

  // If a module is imported both at runtime and via `import type`, runtime takes precedence
  for (const spec of runtimeSet) {
    typeOnlySet.delete(spec);
  }

  const runtime = Array.from(runtimeSet).slice(0, 60);
  const typeOnly = Array.from(typeOnlySet).slice(0, 60);
  const all = Array.from(new Set([...runtime, ...typeOnly])).slice(0, 80);
  return { all, runtime, typeOnly };
}

function extractExpressRoutes(content: string): string[] {
  const routes = new Set<string>();
  const re = /\b(?:router|app)\.(get|post|put|patch|delete)\s*\(\s*['"]([^'"]+)['"]/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (m[1] && m[2]) {
      routes.add(`${m[1].toUpperCase()} ${m[2]}`);
    }
  }
  return Array.from(routes).slice(0, 60);
}

function resolveRelativeImport(
  fromRelPath: string,
  specifier: string,
  allFilesSet: Set<string>
): string | null {
  if (!specifier.startsWith('.')) return null;
  const baseDir = path.posix.dirname(fromRelPath.replace(/\\/g, '/'));
  const joined = path.posix.normalize(path.posix.join(baseDir, specifier));
  const candidates = [
    joined,
    `${joined}.ts`,
    `${joined}.tsx`,
    `${joined}.js`,
    `${joined}.jsx`,
    `${joined}.py`,
    `${joined}/index.ts`,
    `${joined}/index.tsx`,
    `${joined}/index.js`,
  ];
  for (const c of candidates) {
    if (allFilesSet.has(c)) return c;
  }
  return null;
}

interface DomainScopeRule {
  id: string;
  patterns: RegExp[];
  preferredSubpaths: string[];
  preferredCategories: ProjectFileCategory[];
  competingSubpaths: string[];
  labelAr: string;
}

const DOMAIN_SCOPE_RULES: ReadonlyArray<DomainScopeRule> = [
  {
    id: 'selfdev',
    patterns: [
      /تطوير\s*ذاتي/i,
      /التطوير\s*الذاتي/i,
      /\bself[-_\s]?dev\b/i,
      /\/api\/self-dev/i,
      /\bselfDev[A-Za-z]*\b/,
      /\b(agentCore|agentModelAdapter|projectIndexer|devMemoryStore|devPlanner|researchTool)\b/i,
    ],
    preferredSubpaths: ['engine/selfdev/', 'src/components/selfdev/', 'src/core/selfdev/'],
    preferredCategories: ['selfdev'],
    competingSubpaths: ['engine/dev/', 'src/components/dev/', 'src/core/dev/'],
    labelAr: 'وحدة «تطوير ذاتي» (Self-Development)',
  },
  {
    id: 'dev_control',
    patterns: [
      /مركز\s*(?:تحكم\s*)?المطور/i,
      /لوحة\s*المطور/i,
      /\bdev\s*control\b/i,
      /\bdevControl[A-Za-z]*\b/,
      /\/api\/dev\b/i,
      /\bdiagnostics\/run\b/i,
      /\bdevTelemetry\b/i,
    ],
    preferredSubpaths: ['engine/dev/', 'src/components/dev/', 'src/core/dev/'],
    preferredCategories: ['engine'],
    competingSubpaths: ['engine/selfdev/'],
    labelAr: 'مركز تحكم المطور (Dev Control)',
  },
  {
    id: 'worker',
    patterns: [
      /عامل\s*التدريب/i,
      /\btraining\s*worker\b/i,
      /\bdroe-training-worker\b/i,
      /\bq?lora\b/i,
      /\bfine[-_\s]?tun/i,
      /تدريب\s*النماذج/i,
    ],
    preferredSubpaths: ['droe-training-worker/'],
    preferredCategories: ['worker'],
    competingSubpaths: [],
    labelAr: 'عامل التدريب (droe-training-worker)',
  },
  {
    id: 'media',
    patterns: [
      /استوديو\s*الوسائط/i,
      /\bmedia\s*studio\b/i,
      /\bstoryPlanner\b/i,
      /\bproductionOrchestrator\b/i,
      /\/api\/media\b/i,
    ],
    preferredSubpaths: ['engine/media/', 'src/components/pages/CreativeStudioPage.tsx'],
    preferredCategories: ['engine'],
    competingSubpaths: [],
    labelAr: 'استوديو الوسائط (Media Studio)',
  },
  {
    id: 'instagram',
    patterns: [
      /إنستغرام|انستقرام|انستغرام/i,
      /\binstagram\b/i,
      /\/api\/instagram\b/i,
    ],
    preferredSubpaths: ['engine/instagram/', 'src/components/pages/InstagramContentPage.tsx'],
    preferredCategories: ['engine'],
    competingSubpaths: [],
    labelAr: 'وحدة إنستغرام (Instagram)',
  },
  {
    id: 'gateway',
    patterns: [
      /بوابة\s*التوجيه/i,
      /\bCapabilityRouter\b/i,
      /\bTaskClassifier\b/i,
      /\bgateway\b/i,
    ],
    preferredSubpaths: ['engine/gateway/'],
    preferredCategories: ['engine'],
    competingSubpaths: [],
    labelAr: 'بوابة التوجيه (Gateway)',
  },
  {
    id: 'core_engine',
    patterns: [
      /المحرك\s*الأساسي/i,
      /\bConversationOrchestrator\b/i,
      /\bEngineManager\b/i,
      /\bResponseStreamHandler\b/i,
      /\bapiRouter\b/i,
      /\bHttpEngineAdapter\b/i,
      /\buseConversations\b/i,
      /\/api\/chat\b/i,
    ],
    preferredSubpaths: ['engine/core/', 'engine/server/', 'engine/providers/'],
    preferredCategories: ['engine'],
    competingSubpaths: [],
    labelAr: 'المحرك الأساسي والخادم (Core Engine)',
  },
];

const EXPLICIT_PATH_REGEX =
  /(?:^|[\s(`'"«\[])((?:engine|src|droe-training-worker|android|ios)\/[A-Za-z0-9_.\-/]+|server\.ts|package\.json|vite\.config\.ts)(?=$|[\s)`'"»\],.:;!؟?])/g;

const API_ROUTE_SCOPE_MAP: ReadonlyArray<{ pattern: RegExp; subpath: string; domainId: string }> = [
  { pattern: /\/api\/self-dev(?:\/[a-z0-9_-]*)?/i, subpath: 'engine/selfdev/', domainId: 'selfdev' },
  { pattern: /\/api\/dev(?:\/[a-z0-9_-]*)?/i, subpath: 'engine/dev/', domainId: 'dev_control' },
  { pattern: /\/api\/media(?:\/[a-z0-9_-]*)?/i, subpath: 'engine/media/', domainId: 'media' },
  { pattern: /\/api\/instagram(?:\/[a-z0-9_-]*)?/i, subpath: 'engine/instagram/', domainId: 'instagram' },
  { pattern: /\/api\/(?:chat|models|gateway|files|library|search|context)(?:\/[a-z0-9_-]*)?/i, subpath: 'engine/server/', domainId: 'core_engine' },
];

/**
 * Infers the developer's intended project scope from explicit file/directory paths,
 * API route prefixes, and bilingual DROE domain terminology so the ReAct agent stays
 * focused on the requested module instead of drifting into sibling modules.
 */
export function inferTaskScope(prompt: string): InferredTaskScope {
  const explicitSet = new Set<string>();
  const preferredSubpaths = new Set<string>();
  const preferredCategories = new Set<ProjectFileCategory>();
  const matchedDomainIds = new Set<string>();
  const competingSubpaths = new Set<string>();
  const reasons: string[] = [];

  // 1. Explicit workspace paths in the request
  let m: RegExpExecArray | null;
  EXPLICIT_PATH_REGEX.lastIndex = 0;
  while ((m = EXPLICIT_PATH_REGEX.exec(prompt)) !== null) {
    const raw = (m[1] ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!raw || raw.includes('..') || isForbiddenRelativePath(raw)) continue;
    explicitSet.add(raw);
    const dir = raw.endsWith('/') || !path.posix.basename(raw).includes('.')
      ? (raw.endsWith('/') ? raw : `${raw}/`)
      : `${path.posix.dirname(raw)}/`;
    if (dir && dir !== './') {
      preferredSubpaths.add(dir);
    }
    if (raw.startsWith('engine/selfdev/')) {
      matchedDomainIds.add('selfdev');
      competingSubpaths.add('engine/dev/');
    } else if (raw.startsWith('engine/dev/')) {
      matchedDomainIds.add('dev_control');
      competingSubpaths.add('engine/selfdev/');
    }
  }

  if (explicitSet.size > 0) {
    reasons.push(`مسارات محددة صراحةً: ${Array.from(explicitSet).join(', ')}`);
  }

  // 2. API route prefixes in the request
  for (const routeRule of API_ROUTE_SCOPE_MAP) {
    if (routeRule.pattern.test(prompt)) {
      preferredSubpaths.add(routeRule.subpath);
      matchedDomainIds.add(routeRule.domainId);
    }
  }

  // 3. Domain keyword matching (Arabic + English)
  for (const rule of DOMAIN_SCOPE_RULES) {
    if (rule.patterns.some((re) => re.test(prompt))) {
      matchedDomainIds.add(rule.id);
      for (const sp of rule.preferredSubpaths) preferredSubpaths.add(sp);
      for (const cat of rule.preferredCategories) preferredCategories.add(cat);
      for (const comp of rule.competingSubpaths) competingSubpaths.add(comp);
      reasons.push(rule.labelAr);
    }
  }

  // If both competing domains were explicitly asked for, clear the conflict warning
  for (const sp of preferredSubpaths) {
    competingSubpaths.delete(sp);
  }
  if (matchedDomainIds.has('selfdev') && matchedDomainIds.has('dev_control')) {
    competingSubpaths.delete('engine/dev/');
    competingSubpaths.delete('engine/selfdev/');
  }

  const strict = explicitSet.size > 0 || (matchedDomainIds.size === 1 && preferredSubpaths.size > 0);
  return {
    explicitPaths: Array.from(explicitSet),
    preferredSubpaths: Array.from(preferredSubpaths),
    preferredCategories: Array.from(preferredCategories),
    matchedDomainIds: Array.from(matchedDomainIds),
    competingSubpaths: Array.from(competingSubpaths),
    strict,
    reasonAr: reasons.length > 0 ? Array.from(new Set(reasons)).join(' + ') : '',
  };
}

interface InternalFileEntry extends IndexedProjectFile {
  contentLower: string;
  lines: string[];
  tokenSet: Set<string>;
}

/**
 * Read-only Project Understanding Engine for DROE Self-Development Agent (Batch 7B).
 *
 * Indexes workspace structure, exports, typed dependency graph (runtime vs `import type`,
 * forward & reverse, cycle-safe multi-level transitive impact), Express routes, React pages,
 * Python worker modules, and supports scope-aware bilingual code/symbol search while strictly
 * excluding secrets, `.env*`, and escaped symlinks.
 */
export class ProjectIndexer {
  private readonly rootReal: string;
  private readonly maxFiles: number;
  private readonly cacheTtlMs: number;
  private lastIndexedAtMs = 0;
  private files = new Map<string, InternalFileEntry>();
  private reverseDeps = new Map<string, string[]>();
  private reverseRuntimeDeps = new Map<string, string[]>();
  private reverseTypeOnlyDeps = new Map<string, string[]>();
  private truncated = false;

  constructor(
    projectRoot: string,
    options: { maxFiles?: number; cacheTtlMs?: number } = {}
  ) {
    this.rootReal = fs.realpathSync(path.resolve(projectRoot));
    this.maxFiles = Math.max(20, Math.min(options.maxFiles ?? MAX_INDEX_FILES, 1_500));
    this.cacheTtlMs = Math.max(500, options.cacheTtlMs ?? INDEX_CACHE_TTL_MS);
  }

  public getRootPath(): string {
    return this.rootReal;
  }

  public refreshIndex(force = false): void {
    const now = Date.now();
    if (!force && this.files.size > 0 && now - this.lastIndexedAtMs < this.cacheTtlMs) {
      return;
    }

    const nextFiles = new Map<string, InternalFileEntry>();
    let truncated = false;

    const walk = (dirAbs: string) => {
      if (nextFiles.size >= this.maxFiles) {
        truncated = true;
        return;
      }
      let items: fs.Dirent[];
      try {
        items = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) =>
          a.name.localeCompare(b.name)
        );
      } catch {
        return;
      }

      for (const item of items) {
        if (nextFiles.size >= this.maxFiles) {
          truncated = true;
          return;
        }
        if (SKIP_WORKSPACE_DIRS.has(item.name)) continue;
        if (FORBIDDEN_WORKSPACE_FILE_PATTERNS.some((re) => re.test(item.name))) continue;

        const abs = path.join(dirAbs, item.name);
        let realAbs: string;
        try {
          realAbs = fs.realpathSync(abs);
        } catch {
          continue;
        }
        if (realAbs !== this.rootReal && !realAbs.startsWith(this.rootReal + path.sep)) {
          continue;
        }

        const rel = path.relative(this.rootReal, realAbs).replace(/\\/g, '/');
        if (!rel || isForbiddenRelativePath(rel)) continue;

        if (item.isDirectory()) {
          walk(realAbs);
        } else if (item.isFile()) {
          const ext = path.extname(item.name).toLowerCase();
          if (!TEXT_EXTENSIONS.has(ext) && item.name !== 'Dockerfile') continue;
          let stat: fs.Stats;
          try {
            stat = fs.statSync(realAbs);
          } catch {
            continue;
          }
          if (stat.size > MAX_FILE_SIZE_BYTES) continue;

          let raw: string;
          try {
            raw = fs.readFileSync(realAbs, 'utf8');
          } catch {
            continue;
          }
          if (raw.includes('\0')) continue;

          const scrubbed = scrubSensitiveText(raw);
          const lines = scrubbed.split(/\r?\n/);
          const isCode = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py'].includes(ext);
          const exportsList =
            ext === '.py'
              ? extractPythonExports(scrubbed)
              : isCode
                ? extractTsExports(scrubbed)
                : [];
          const extractedImports = isCode
            ? extractTypedImports(scrubbed, ext)
            : { all: [], runtime: [], typeOnly: [] };
          const expressRoutes =
            isCode && ext !== '.py' ? extractExpressRoutes(scrubbed) : [];
          const isReactComponent =
            ext === '.tsx' && /export\s+(?:default\s+)?(?:function|const)\s+[A-Z]/.test(scrubbed);

          const tokenSource = `${rel} ${exportsList.join(' ')} ${scrubbed.slice(0, 6_000)}`;
          const tokenSet = new Set(tokenizeBilingual(tokenSource));

          nextFiles.set(rel, {
            path: rel,
            ext,
            category: classifyCategory(rel),
            sizeBytes: stat.size,
            lineCount: lines.length,
            exports: exportsList,
            imports: extractedImports.all,
            runtimeRawImports: extractedImports.runtime,
            typeOnlyRawImports: extractedImports.typeOnly,
            resolvedDeps: [],
            runtimeDeps: [],
            typeOnlyDeps: [],
            expressRoutes,
            isReactComponent,
            contentLower: scrubbed.toLowerCase(),
            lines,
            tokenSet,
          });
        }
      }
    };

    walk(this.rootReal);

    // Build forward & reverse dependency graphs (runtime vs type-only) across indexed files
    const allPaths = new Set(nextFiles.keys());
    const nextReverseAll = new Map<string, Set<string>>();
    const nextReverseRuntime = new Map<string, Set<string>>();
    const nextReverseTypeOnly = new Map<string, Set<string>>();

    for (const entry of nextFiles.values()) {
      const runtimeResolved = new Set<string>();
      const typeOnlyResolved = new Set<string>();

      for (const spec of entry.runtimeRawImports) {
        const target = resolveRelativeImport(entry.path, spec, allPaths);
        if (target && target !== entry.path) {
          runtimeResolved.add(target);
        }
      }
      for (const spec of entry.typeOnlyRawImports) {
        const target = resolveRelativeImport(entry.path, spec, allPaths);
        if (target && target !== entry.path && !runtimeResolved.has(target)) {
          typeOnlyResolved.add(target);
        }
      }

      entry.runtimeDeps = Array.from(runtimeResolved).sort();
      entry.typeOnlyDeps = Array.from(typeOnlyResolved).sort();
      entry.resolvedDeps = Array.from(new Set([...entry.runtimeDeps, ...entry.typeOnlyDeps])).sort();

      for (const target of entry.runtimeDeps) {
        if (!nextReverseAll.has(target)) nextReverseAll.set(target, new Set());
        if (!nextReverseRuntime.has(target)) nextReverseRuntime.set(target, new Set());
        nextReverseAll.get(target)!.add(entry.path);
        nextReverseRuntime.get(target)!.add(entry.path);
      }
      for (const target of entry.typeOnlyDeps) {
        if (!nextReverseAll.has(target)) nextReverseAll.set(target, new Set());
        nextReverseAll.get(target)!.add(entry.path);
        if (!nextReverseRuntime.get(target)?.has(entry.path)) {
          if (!nextReverseTypeOnly.has(target)) nextReverseTypeOnly.set(target, new Set());
          nextReverseTypeOnly.get(target)!.add(entry.path);
        }
      }
    }

    // Ensure no file appears in both reverseRuntime and reverseTypeOnly for the same target
    for (const [target, rtSet] of nextReverseRuntime.entries()) {
      const typeSet = nextReverseTypeOnly.get(target);
      if (!typeSet) continue;
      for (const rtDependent of rtSet) {
        typeSet.delete(rtDependent);
      }
    }

    const toSortedMap = (src: Map<string, Set<string>>): Map<string, string[]> => {
      const out = new Map<string, string[]>();
      for (const [k, v] of src.entries()) {
        if (v.size > 0) {
          out.set(k, Array.from(v).sort());
        }
      }
      return out;
    };

    this.files = nextFiles;
    this.reverseDeps = toSortedMap(nextReverseAll);
    this.reverseRuntimeDeps = toSortedMap(nextReverseRuntime);
    this.reverseTypeOnlyDeps = toSortedMap(nextReverseTypeOnly);
    this.truncated = truncated;
    this.lastIndexedAtMs = now;
  }

  public getProjectOverview(): ProjectOverviewSnapshot {
    this.refreshIndex();
    const byCategory: Record<ProjectFileCategory, number> = {
      engine: 0,
      selfdev: 0,
      worker: 0,
      frontend: 0,
      test: 0,
      config: 0,
      docs: 0,
      mobile: 0,
      other: 0,
    };
    let totalLines = 0;
    const expressRoutes: Array<{ file: string; route: string }> = [];
    const reactPages: string[] = [];
    const workerModules: string[] = [];
    const testFiles: string[] = [];
    const entryPoints: string[] = [];

    for (const entry of this.files.values()) {
      byCategory[entry.category] += 1;
      totalLines += entry.lineCount;
      for (const r of entry.expressRoutes) {
        expressRoutes.push({ file: entry.path, route: r });
      }
      if (entry.path.startsWith('src/components/pages/') && entry.isReactComponent) {
        reactPages.push(entry.path);
      }
      if (entry.category === 'worker' && entry.ext === '.py') {
        workerModules.push(entry.path);
      }
      if (entry.category === 'test') {
        testFiles.push(entry.path);
      }
      if (
        entry.path === 'server.ts' ||
        entry.path === 'src/App.tsx' ||
        entry.path === 'src/main.tsx' ||
        entry.path === 'droe-training-worker/worker/app.py' ||
        entry.path === 'engine/core/EngineManager.ts' ||
        entry.path === 'engine/selfdev/agent/agentCore.ts'
      ) {
        entryPoints.push(entry.path);
      }
    }

    const dependencyHubs = Array.from(this.files.values())
      .map((entry) => ({
        path: entry.path,
        importedByCount: this.reverseDeps.get(entry.path)?.length ?? 0,
        runtimeImportedByCount: this.reverseRuntimeDeps.get(entry.path)?.length ?? 0,
        typeOnlyImportedByCount: this.reverseTypeOnlyDeps.get(entry.path)?.length ?? 0,
        importsCount: entry.resolvedDeps.length,
      }))
      .filter((h) => h.importedByCount > 0)
      .sort((a, b) => b.importedByCount - a.importedByCount)
      .slice(0, 12);

    return {
      indexedAt: new Date(this.lastIndexedAtMs).toISOString(),
      totalFiles: this.files.size,
      totalLines,
      byCategory,
      entryPoints: entryPoints.sort(),
      expressRoutes: expressRoutes.slice(0, 80),
      reactPages: reactPages.sort(),
      workerModules: workerModules.sort(),
      testFiles: testFiles.sort(),
      dependencyHubs,
      truncated: this.truncated,
    };
  }

  public searchCode(
    rawQuery: string,
    options: {
      category?: ProjectFileCategory;
      subpath?: string;
      preferSubpaths?: string[];
      preferCategories?: ProjectFileCategory[];
      limit?: number;
    } = {}
  ): CodeSearchHit[] {
    this.refreshIndex();
    const query = rawQuery.trim();
    if (!query) return [];

    const limit = Math.max(1, Math.min(options.limit ?? 10, 25));
    const normSubpath = options.subpath
      ? options.subpath.trim().replace(/\\/g, '/').replace(/^\.\//, '')
      : '';
    if (normSubpath && (normSubpath.includes('..') || isForbiddenRelativePath(normSubpath))) {
      throw new Error('Search subpath is forbidden or escapes workspace root.');
    }

    const preferSubpaths = (options.preferSubpaths ?? [])
      .map((s) => s.trim().replace(/\\/g, '/').replace(/^\.\//, ''))
      .filter((s) => s && !s.includes('..') && !isForbiddenRelativePath(s));
    const preferCategories = new Set(options.preferCategories ?? []);

    const needleLower = query.toLowerCase();
    const queryTokens = tokenizeBilingual(query);
    const hits: CodeSearchHit[] = [];

    for (const entry of this.files.values()) {
      if (options.category && entry.category !== options.category) continue;
      if (normSubpath && !entry.path.startsWith(normSubpath)) continue;

      let score = 0;
      const pathLower = entry.path.toLowerCase();

      if (pathLower.includes(needleLower)) {
        score += 10;
      }
      if (entry.exports.some((e) => e.toLowerCase().includes(needleLower))) {
        score += 8;
      }

      const matchedLines: Array<{ line: number; text: string }> = [];
      for (let i = 0; i < entry.lines.length; i += 1) {
        const line = entry.lines[i]!;
        const lineLower = line.toLowerCase();
        const lineNorm = normalizeArabicAndEnglish(line);
        const exactHit = lineLower.includes(needleLower);
        const tokenHit =
          !exactHit &&
          queryTokens.length > 0 &&
          queryTokens.every((tok) => lineNorm.includes(tok));

        if (exactHit || tokenHit) {
          score += exactHit ? 3 : 1.5;
          if (matchedLines.length < 4) {
            matchedLines.push({
              line: i + 1,
              text: scrubSensitiveText(line.trim()).slice(0, 200),
            });
          }
        }
      }

      if (queryTokens.length > 0) {
        let tokenOverlap = 0;
        for (const tok of queryTokens) {
          if (entry.tokenSet.has(tok)) tokenOverlap += 1;
        }
        if (tokenOverlap > 0) {
          score += (tokenOverlap / queryTokens.length) * 4;
        }
      }

      if (score > 0) {
        const matchesSubpath =
          preferSubpaths.length > 0 && preferSubpaths.some((sp) => entry.path.startsWith(sp));
        const matchesCategory = preferCategories.has(entry.category);
        const inPreferredScope =
          preferSubpaths.length > 0 || preferCategories.size > 0
            ? matchesSubpath || matchesCategory
            : undefined;

        if (matchesSubpath) {
          score += 12;
        } else if (matchesCategory) {
          score += 6;
        }

        hits.push({
          path: entry.path,
          category: entry.category,
          score: Number(score.toFixed(2)),
          ...(inPreferredScope !== undefined ? { inPreferredScope } : {}),
          matches: matchedLines,
          exports: entry.exports.slice(0, 10),
        });
      }
    }

    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  private getEdgeNeighbors(
    filePath: string,
    direction: 'imports' | 'importedBy',
    runtimeOnly: boolean
  ): Array<{ path: string; kind: DependencyEdgeKind }> {
    const entry = this.files.get(filePath);
    if (direction === 'imports') {
      if (!entry) return [];
      const rt = entry.runtimeDeps.map((p) => ({ path: p, kind: 'runtime' as const }));
      if (runtimeOnly) return rt;
      const ty = entry.typeOnlyDeps.map((p) => ({ path: p, kind: 'type_only' as const }));
      return [...rt, ...ty];
    }
    const rt = (this.reverseRuntimeDeps.get(filePath) ?? []).map((p) => ({
      path: p,
      kind: 'runtime' as const,
    }));
    if (runtimeOnly) return rt;
    const ty = (this.reverseTypeOnlyDeps.get(filePath) ?? []).map((p) => ({
      path: p,
      kind: 'type_only' as const,
    }));
    return [...rt, ...ty];
  }

  private traverseTransitive(
    startPath: string,
    direction: 'imports' | 'importedBy',
    maxDepth: number,
    maxNodes = 120
  ): {
    nodes: TransitiveDependencyNode[];
    runtimeOnlyPaths: Set<string>;
    cycles: DependencyCycleRecord[];
    truncated: boolean;
  } {
    // 1. Collect all nodes reachable via pure runtime edges (BFS, cycle-safe)
    const runtimeReachable = new Set<string>([startPath]);
    const rtQueue: Array<{ path: string; depth: number }> = [{ path: startPath, depth: 0 }];
    while (rtQueue.length > 0) {
      const cur = rtQueue.shift()!;
      if (cur.depth >= maxDepth) continue;
      for (const next of this.getEdgeNeighbors(cur.path, direction, true)) {
        if (!runtimeReachable.has(next.path)) {
          runtimeReachable.add(next.path);
          rtQueue.push({ path: next.path, depth: cur.depth + 1 });
        }
      }
    }
    runtimeReachable.delete(startPath);

    // 2. Full BFS across runtime + type-only edges with explicit cycle detection
    const visited = new Set<string>([startPath]);
    const parentChain = new Map<string, string[]>([[startPath, [startPath]]]);
    const nodes: TransitiveDependencyNode[] = [];
    const cycles: DependencyCycleRecord[] = [];
    const seenCycleKeys = new Set<string>();
    const queue: Array<{ path: string; depth: number }> = [{ path: startPath, depth: 0 }];
    let truncated = false;

    while (queue.length > 0) {
      const cur = queue.shift()!;
      const curChain = parentChain.get(cur.path) ?? [cur.path];
      if (cur.depth >= maxDepth) continue;

      const neighbors = this.getEdgeNeighbors(cur.path, direction, false);
      for (const next of neighbors) {
        if (next.path === startPath || curChain.includes(next.path)) {
          const key = `${cur.path}->${next.path}:${next.kind}`;
          if (!seenCycleKeys.has(key) && cycles.length < 20) {
            seenCycleKeys.add(key);
            const idx = curChain.indexOf(next.path);
            const cyclePath = idx >= 0 ? [...curChain.slice(idx), next.path] : [cur.path, next.path];
            cycles.push({
              from: cur.path,
              to: next.path,
              edgeKind: next.kind,
              path: cyclePath,
            });
          }
          continue;
        }

        if (visited.has(next.path)) continue;
        if (nodes.length >= maxNodes) {
          truncated = true;
          continue;
        }

        visited.add(next.path);
        parentChain.set(next.path, [...curChain, next.path]);
        const targetEntry = this.files.get(next.path);
        nodes.push({
          path: next.path,
          category: targetEntry?.category ?? classifyCategory(next.path),
          depth: cur.depth + 1,
          relation: runtimeReachable.has(next.path) ? 'runtime' : 'type_only',
          via: cur.path,
        });
        queue.push({ path: next.path, depth: cur.depth + 1 });
      }
    }

    nodes.sort((a, b) => a.depth - b.depth || a.path.localeCompare(b.path));
    return { nodes, runtimeOnlyPaths: runtimeReachable, cycles, truncated };
  }

  public getFileDependencies(
    relativePath: string,
    options: { maxDepth?: number } = {}
  ): FileDependencyReport {
    this.refreshIndex();
    const real = resolveConfinedWorkspacePath(this.rootReal, relativePath);
    const rel = path.relative(this.rootReal, real).replace(/\\/g, '/');
    const entry = this.files.get(rel);
    if (!entry) {
      throw new Error(`File "${rel}" is not in the indexed text workspace.`);
    }

    const maxDepth = Math.max(1, Math.min(Math.round(options.maxDepth ?? 4), 10));
    const importedByRuntime = this.reverseRuntimeDeps.get(entry.path) ?? [];
    const importedByTypeOnly = this.reverseTypeOnlyDeps.get(entry.path) ?? [];
    const importedByAll = this.reverseDeps.get(entry.path) ?? [];

    // Direct mutual cycles (A <-> B) tagged with exact import kind in each direction
    const directCycles: FileDependencyReport['directCycles'] = [];
    for (const outDep of entry.resolvedDeps) {
      const outKind: DependencyEdgeKind = entry.runtimeDeps.includes(outDep)
        ? 'runtime'
        : 'type_only';
      if (importedByRuntime.includes(outDep)) {
        directCycles.push({ path: outDep, outgoingKind: outKind, incomingKind: 'runtime' });
      } else if (importedByTypeOnly.includes(outDep)) {
        directCycles.push({ path: outDep, outgoingKind: outKind, incomingKind: 'type_only' });
      }
    }

    const forwardTx = this.traverseTransitive(entry.path, 'imports', maxDepth);
    const reverseTx = this.traverseTransitive(entry.path, 'importedBy', maxDepth);

    const runtimeImportedByAll = reverseTx.nodes
      .filter((n) => n.relation === 'runtime')
      .map((n) => n.path)
      .sort();
    const typeOnlyOnlyImportedBy = reverseTx.nodes
      .filter((n) => n.relation === 'type_only')
      .map((n) => n.path)
      .sort();

    const indirectRuntimeCount = reverseTx.nodes.filter(
      (n) => n.depth >= 2 && n.relation === 'runtime'
    ).length;
    const indirectTypeOnlyCount = reverseTx.nodes.filter(
      (n) => n.depth >= 2 && n.relation === 'type_only'
    ).length;

    const affectedCategories: Partial<Record<ProjectFileCategory, number>> = {};
    const affectedTestFiles: string[] = [];
    for (const node of reverseTx.nodes) {
      affectedCategories[node.category] = (affectedCategories[node.category] ?? 0) + 1;
      if (node.category === 'test') {
        affectedTestFiles.push(node.path);
      }
    }
    affectedTestFiles.sort();

    const runtimeImpactCount = runtimeImportedByAll.length;
    const totalImpactCount = reverseTx.nodes.length;
    const crossCategoryCount = Object.keys(affectedCategories).filter((c) => c !== 'test').length;
    let riskLevel: FileDependencyImpactSummary['riskLevel'] = 'low';
    if (runtimeImpactCount >= 15 || (runtimeImpactCount >= 10 && crossCategoryCount >= 3)) {
      riskLevel = 'critical';
    } else if (runtimeImpactCount >= 6 || totalImpactCount >= 12) {
      riskLevel = 'high';
    } else if (runtimeImpactCount >= 2 || totalImpactCount >= 4) {
      riskLevel = 'medium';
    }

    const mergedCyclesMap = new Map<string, DependencyCycleRecord>();
    for (const c of [...forwardTx.cycles, ...reverseTx.cycles]) {
      mergedCyclesMap.set(`${c.from}->${c.to}:${c.edgeKind}`, c);
    }

    return {
      path: entry.path,
      category: entry.category,
      lineCount: entry.lineCount,
      exports: entry.exports,
      rawImports: entry.imports,
      imports: entry.resolvedDeps,
      runtimeImports: entry.runtimeDeps,
      typeOnlyImports: entry.typeOnlyDeps,
      importedBy: importedByAll,
      importedByRuntime,
      importedByTypeOnly,
      directCycles,
      transitive: {
        maxDepth,
        truncated: forwardTx.truncated || reverseTx.truncated,
        imports: forwardTx.nodes,
        importedBy: reverseTx.nodes,
        runtimeImportedBy: runtimeImportedByAll,
        typeOnlyOnlyImportedBy,
        cyclesDetected: Array.from(mergedCyclesMap.values()),
        impactSummary: {
          directRuntimeDependentsCount: importedByRuntime.length,
          directTypeOnlyDependentsCount: importedByTypeOnly.length,
          indirectRuntimeDependentsCount: indirectRuntimeCount,
          indirectTypeOnlyOnlyDependentsCount: indirectTypeOnlyCount,
          totalAffectedDependentsCount: totalImpactCount,
          affectedCategories,
          affectedTestFiles,
          riskLevel,
        },
      },
      expressRoutes: entry.expressRoutes,
    };
  }
}
