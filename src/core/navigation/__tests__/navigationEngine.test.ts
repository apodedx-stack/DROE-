import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRouteUrl,
  DEFAULT_NAVIGATION_ROUTE,
  deserializeNavigationState,
  normalizeNavigationRoute,
  parseRouteUrl,
  PRIMARY_SECTIONS,
  serializeNavigationState,
} from '../navigationEngine.ts';

test('defines all 7 primary sections in the exact requested order', () => {
  assert.equal(PRIMARY_SECTIONS.length, 7);
  assert.deepEqual(
    PRIMARY_SECTIONS.map((s) => s.id),
    ['chats', 'projects', 'files', 'studio', 'agents', 'research', 'command']
  );
  assert.deepEqual(
    PRIMARY_SECTIONS.map((s) => s.label),
    [
      'المحادثات والذكاء',
      'المشاريع والبناء',
      'الملفات والمعرفة',
      'استوديو الإبداع والتصنيع',
      'الوكلاء والتنفيذ',
      'البحث والتحليل',
      'القيادة والتحكم',
    ]
  );
});

test('builds and parses independent URLs for every section and subpage', () => {
  for (const section of PRIMARY_SECTIONS) {
    for (const sub of section.subpages) {
      const route = normalizeNavigationRoute({
        scope: section.requiresDeveloperScope ? 'developer' : 'default',
        section: section.id,
        subpage: sub.id as typeof DEFAULT_NAVIGATION_ROUTE.subpage,
        projectId:
          section.id === 'projects' && sub.id === 'detail' ? 'proj_alpha' : null,
        searchQuery: section.id === 'files' && sub.id === 'search' ? 'مستند' : '',
      });

      const url = buildRouteUrl(route);
      const parsedUrl = new URL(`https://droe.local${url}`);
      const roundTripped = parseRouteUrl(
        parsedUrl.pathname,
        parsedUrl.search,
        parsedUrl.hash
      );

      if (route.section === 'chats' && route.subpage === 'active' && !route.projectId && !route.searchQuery) {
        assert.equal(url, '/');
        assert.equal(roundTripped, null);
      } else {
        assert.ok(roundTripped, `Expected valid parse for ${url}`);
        assert.equal(roundTripped.section, route.section);
        assert.equal(roundTripped.subpage, route.subpage);
        assert.equal(roundTripped.scope, route.scope);
        assert.equal(roundTripped.projectId, route.projectId);
        assert.equal(roundTripped.searchQuery, route.searchQuery);
      }
    }
  }
});

test('enforces strict default vs developer scope isolation', () => {
  const forcedDev = normalizeNavigationRoute({
    scope: 'default',
    section: 'command',
    subpage: 'engines',
  });
  assert.equal(forcedDev.scope, 'developer');
  assert.equal(buildRouteUrl(forcedDev), '/developer/command/engines');

  const devFiles = parseRouteUrl('/developer/files/search', '?q=droe&project=p1');
  assert.deepEqual(devFiles, {
    scope: 'developer',
    section: 'files',
    subpage: 'search',
    projectId: 'p1',
    searchQuery: 'droe',
  });

  const legacyDevQuery = parseRouteUrl('/', '?dev=1');
  assert.equal(legacyDevQuery?.scope, 'developer');
  assert.equal(legacyDevQuery?.section, 'chats');

  const legacyDevHash = parseRouteUrl('/', '', '#developer');
  assert.equal(legacyDevHash?.scope, 'developer');
  assert.equal(legacyDevHash?.section, 'chats');
});

test('falls back safely when subpage or project detail context is invalid', () => {
  const missingProject = normalizeNavigationRoute({
    scope: 'default',
    section: 'projects',
    subpage: 'detail',
    projectId: null,
  });
  assert.equal(missingProject.subpage, 'all');

  const invalidSub = normalizeNavigationRoute({
    scope: 'default',
    section: 'studio',
    subpage: 'nonexistent' as typeof DEFAULT_NAVIGATION_ROUTE.subpage,
  });
  assert.equal(invalidSub.subpage, 'images');
});

test('serializes and restores navigation state for browser Refresh persistence', () => {
  const original = normalizeNavigationRoute({
    scope: 'default',
    section: 'research',
    subpage: 'web',
    projectId: 'proj_123',
    searchQuery: 'تقرير معماري',
  });
  const encoded = serializeNavigationState(original);
  const restored = deserializeNavigationState(encoded);
  assert.deepEqual(restored, original);
  assert.equal(deserializeNavigationState('not-json'), null);
  assert.equal(deserializeNavigationState(JSON.stringify({ section: 'unknown' })), null);
});
