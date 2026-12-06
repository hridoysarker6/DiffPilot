// Base URL e path thakle (https://host/welcome-sales) route path er age oi prefix boshe.
export const basePrefix = (base) => new URL(base).pathname.replace(/\/+$/, '');

export function joinUrl(base, p) {
  const b = new URL(base);
  const prefix = b.pathname.replace(/\/+$/, '');
  const path = p.startsWith('/') ? p : `/${p}`;
  // User nijei prefix shoho likhe thakle double kori na
  if (prefix && (path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`))) return b.origin + path;
  return b.origin + prefix + path;
}

// Site er pathname theke prefix bad dei (crawl/home path relative rakhar jonno)
export function relPath(base, pathname) {
  const prefix = basePrefix(base);
  if (prefix && (pathname === prefix || pathname.startsWith(`${prefix}/`))) return pathname.slice(prefix.length) || '/';
  return pathname;
}

// Route er module (batch) = prothom `depth` ta segment: /sc/fo-performance-report -> /sc
export function moduleOf(p, depth = 1) {
  const segs = String(p).split(/[?#]/)[0].split('/').filter(Boolean);
  return segs.length ? `/${segs.slice(0, Math.max(1, depth)).join('/')}` : '/';
}
