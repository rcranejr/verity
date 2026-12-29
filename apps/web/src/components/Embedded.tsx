import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { createPath, parsePath, Router, UNSAFE_LocationContext, UNSAFE_NavigationContext, UNSAFE_RouteContext, useLocation, type Navigator, type To } from "react-router-dom";

/** Selverity's own pages, given to blocks that show one. Kept in a context so a page can hold a page without importing them all. */
export const PageContext = createContext<ReactNode>(null);

const NO_ROUTE = { outlet: null, matches: [], isDataRoute: false };

/**
 * One of Selverity's pages, whole, inside an app a customer built. It gets its own small router: a tab on the page
 * changes the page here, and a link to somewhere else opens that in the full window as usual.
 */
export function Embedded({ path }: { path: string }) {
  const outer = useContext(UNSAFE_NavigationContext).navigator, pages = useContext(PageContext), around = useLocation();
  const [at, setAt] = useState(path);
  const navigator = useMemo<Navigator>(() => {
    const go = (to: To, replace: boolean, state?: unknown) => {
      const t = typeof to === "string" ? parsePath(to) : to, next = createPath({ pathname: t.pathname ?? at.split(/[?#]/)[0], search: t.search, hash: t.hash });
      // Its own tabs and redirects stay here.
      if (replace || next.split(/[?#]/)[0] === at.split(/[?#]/)[0]) setAt(next); else outer.push(to, state);
    };
    return { createHref: (to) => outer.createHref(to), go: (n) => outer.go(n), push: (to, state) => go(to, false, state), replace: (to, state) => go(to, true, state) };
  }, [at, outer]);
  // An app can't hold itself.
  if (/^\/screens/.test(at) || !pages) return null;
  return (
    <div className="embed" data-from={around.pathname}>
      <UNSAFE_LocationContext.Provider value={null as never}><UNSAFE_RouteContext.Provider value={NO_ROUTE}>
        <Router location={at} navigator={navigator}>{pages}</Router>
      </UNSAFE_RouteContext.Provider></UNSAFE_LocationContext.Provider>
    </div>
  );
}
