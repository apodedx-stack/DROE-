import { useCallback, useEffect, useRef, useState } from 'react';
import { APP_CONFIG } from '../config/appConfig';
import {
  areRoutesEqual,
  buildRouteUrl,
  DEFAULT_NAVIGATION_ROUTE,
  deserializeNavigationState,
  normalizeNavigationRoute,
  parseRouteUrl,
  serializeNavigationState,
  type NavigationRoute,
  type NavigationScope,
  type NavigationSubpage,
  type PrimarySectionId,
} from '../core/navigation/navigationEngine';

export interface NavigateOptions {
  replace?: boolean;
  preserveProject?: boolean;
  preserveSearch?: boolean;
}

function resolveInitialRoute(): NavigationRoute {
  if (typeof window === 'undefined') {
    return DEFAULT_NAVIGATION_ROUTE;
  }

  const fromUrl = parseRouteUrl(
    window.location.pathname,
    window.location.search,
    window.location.hash
  );
  if (fromUrl) {
    return fromUrl;
  }

  try {
    const saved = deserializeNavigationState(
      window.localStorage.getItem(APP_CONFIG.storageKeys.navigationState)
    );
    if (saved) {
      return saved;
    }
  } catch {
    // Ignore storage unavailability
  }

  return DEFAULT_NAVIGATION_ROUTE;
}

function persistRoute(route: NavigationRoute): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      APP_CONFIG.storageKeys.navigationState,
      serializeNavigationState(route)
    );
  } catch {
    // Ignore quota errors on navigation cache
  }
}

export function useDroeNavigation() {
  const [route, setRoute] = useState<NavigationRoute>(() => resolveInitialRoute());
  const routeRef = useRef<NavigationRoute>(route);
  routeRef.current = route;

  // Keep browser URL synced on initial mount (handles restored state & legacy dev hints)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const initialUrl = buildRouteUrl(routeRef.current);
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (currentUrl !== initialUrl || window.location.hash) {
      window.history.replaceState(routeRef.current, '', initialUrl);
    }
    persistRoute(routeRef.current);
  }, []);

  // Listen to browser Back / Forward buttons
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = (event: PopStateEvent) => {
      const fromState =
        event.state && typeof event.state === 'object'
          ? normalizeNavigationRoute(event.state as Partial<NavigationRoute>)
          : null;
      const fromUrl = parseRouteUrl(
        window.location.pathname,
        window.location.search,
        window.location.hash
      );
      const next = fromUrl ?? fromState ?? DEFAULT_NAVIGATION_ROUTE;
      routeRef.current = next;
      setRoute(next);
      persistRoute(next);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = useCallback(
    (target: Partial<NavigationRoute>, options?: NavigateOptions) => {
      const current = routeRef.current;
      const merged: Partial<NavigationRoute> = {
        scope: target.scope ?? current.scope,
        section: target.section ?? current.section,
        subpage: target.subpage,
        projectId:
          target.projectId !== undefined
            ? target.projectId
            : options?.preserveProject === false
              ? null
              : current.projectId,
        searchQuery:
          target.searchQuery !== undefined
            ? target.searchQuery
            : options?.preserveSearch === false
              ? ''
              : current.searchQuery,
      };
      const next = normalizeNavigationRoute(merged, current);

      if (areRoutesEqual(current, next)) {
        return;
      }

      routeRef.current = next;
      setRoute(next);
      persistRoute(next);

      if (typeof window !== 'undefined') {
        const nextUrl = buildRouteUrl(next);
        if (options?.replace) {
          window.history.replaceState(next, '', nextUrl);
        } else {
          window.history.pushState(next, '', nextUrl);
        }
      }
    },
    []
  );

  const navigateToSection = useCallback(
    (
      section: PrimarySectionId,
      subpage?: NavigationSubpage,
      extra?: {
        scope?: NavigationScope;
        projectId?: string | null;
        searchQuery?: string;
        replace?: boolean;
      }
    ) => {
      navigate(
        {
          section,
          subpage,
          scope: extra?.scope,
          projectId: extra?.projectId,
          searchQuery: extra?.searchQuery,
        },
        { replace: extra?.replace }
      );
    },
    [navigate]
  );

  const setSearchQuery = useCallback(
    (searchQuery: string) => {
      navigate({ searchQuery }, { replace: true });
    },
    [navigate]
  );

  const setProjectContext = useCallback(
    (projectId: string | null) => {
      navigate({ projectId }, { replace: true });
    },
    [navigate]
  );

  const toggleDeveloperScope = useCallback(() => {
    const current = routeRef.current;
    if (current.scope === 'developer') {
      navigate({ scope: 'default', section: 'chats', subpage: 'active' });
    } else {
      navigate({ scope: 'developer', section: 'chats', subpage: 'active' });
    }
  }, [navigate]);

  return {
    route,
    navigate,
    navigateToSection,
    setSearchQuery,
    setProjectContext,
    toggleDeveloperScope,
  };
}
