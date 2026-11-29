// unai-review-scan — count a scan of a /review QR code, NFC tag or link in the studio's Umami.
//
// Why this exists: every client site answers /review with an edge 302 straight to Google's
// "write a review" page. No HTML loads, so the browser tracker never runs and every review-card
// scan and NFC tap was invisible (measured 2026-11-28: 884 /links visits, 0 /review in 30 days).
// This sends ONE server-side pageview for the request and never touches the redirect itself:
// the caller hands the promise to waitUntil() and returns the normal 302 untouched.
//
// Runs on Cloudflare Workers, Cloudflare Pages Functions and Netlify Edge Functions (Deno).
// Zero dependencies, plain ESM, no Node APIs.

export const DEFAULT_ENDPOINT = 'https://umami-production-5448.up.railway.app/api/send';

/** Paths that count as a review scan. Matched case-insensitively, with or without a trailing slash. */
export const DEFAULT_PATHS = ['/review', '/resena', '/reseña', '/es/review', '/es/resena', '/es/reseña'];

const TIMEOUT_MS = 4000;

/**
 * @param {string} pathname
 * @param {readonly string[]} [paths]
 */
function normalisePath(path) {
  let p = path;
  try {
    p = decodeURIComponent(path);
  } catch {
    // a malformed escape stays as written and simply matches nothing decoded
  }
  p = p.normalize('NFC').toLowerCase();
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p;
}

export function isReviewPath(pathname, paths = DEFAULT_PATHS) {
  const p = normalisePath(pathname);
  // Candidates get the SAME normalisation: a site may list '/rese%C3%B1a' or '/reseña'.
  return paths.some((candidate) => normalisePath(candidate) === p);
}

/**
 * The visitor's IP as the edge platform reports it. Never the X-Forwarded-For chain first:
 * on Cloudflare and Netlify the platform header is the trustworthy one.
 * @param {Headers} headers
 */
export function clientIp(headers) {
  const direct = headers.get('cf-connecting-ip') || headers.get('x-nf-client-connection-ip');
  if (direct) return direct.trim();
  const xff = headers.get('x-forwarded-for');
  return xff ? xff.split(',')[0].trim() : '';
}

/**
 * Why this request must NOT be counted, or null when it should be.
 * @param {Request} request
 * @param {{ hosts: readonly string[] }} opts
 */
export function skipReason(request, opts) {
  if (request.method !== 'GET') return 'method';
  const url = new URL(request.url);
  const host = url.hostname.toLowerCase();
  if (!opts.hosts.map((h) => h.toLowerCase()).includes(host)) return 'host';
  const h = request.headers;
  // The published notice: "If your browser sends a Do Not Track signal, this website records nothing."
  if (h.get('dnt') === '1') return 'dnt';
  if (h.get('sec-gpc') === '1') return 'gpc';
  // Link previews and speculative loads are not a person scanning a code.
  const purpose = `${h.get('sec-purpose') || ''} ${h.get('purpose') || ''} ${h.get('x-moz') || ''}`.toLowerCase();
  if (purpose.includes('prefetch') || purpose.includes('prerender')) return 'prefetch';
  if (!h.get('user-agent')) return 'no-user-agent';
  return null;
}

/**
 * The Umami v3 /api/send body for this request. `ip` and `userAgent` are the visitor's, so the
 * session hash, device and city match what the browser tracker would have recorded.
 * @param {Request} request
 * @param {{ websiteId: string, title?: string, ip?: string }} opts
 */
export function buildPayload(request, opts) {
  const url = new URL(request.url);
  const h = request.headers;
  const language = (h.get('accept-language') || '').split(',')[0].split(';')[0].trim();
  /** @type {Record<string, string>} */
  const payload = {
    website: opts.websiteId,
    hostname: url.hostname,
    url: url.href,
    title: opts.title || 'Review',
    referrer: h.get('referer') || '',
    userAgent: h.get('user-agent') || '',
  };
  if (language) payload.language = language.slice(0, 35);
  const ip = opts.ip || clientIp(h);
  if (ip) payload.ip = ip;
  return { type: 'event', payload };
}

/**
 * Send the scan. Returns a promise that ALWAYS resolves (never rejects, never throws), or null
 * when the request is not counted. Hand the promise to waitUntil(); never await it before
 * answering the visitor.
 *
 * @param {Request} request
 * @param {{ websiteId: string, hosts: readonly string[], endpoint?: string, title?: string, ip?: string,
 *           fetch?: typeof fetch }} opts
 * @returns {Promise<{ ok: boolean, status?: number }> | null}
 */
export function reviewScan(request, opts) {
  try {
    if (!opts || !opts.websiteId || !Array.isArray(opts.hosts)) return null;
    if (skipReason(request, opts)) return null;
    const body = JSON.stringify(buildPayload(request, opts));
    const doFetch = opts.fetch || fetch;
    /** @type {RequestInit} */
    const init = {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': request.headers.get('user-agent') || '' },
      body,
    };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      init.signal = AbortSignal.timeout(TIMEOUT_MS);
    }
    return Promise.resolve()
      .then(() => doFetch(opts.endpoint || DEFAULT_ENDPOINT, init))
      .then((res) => ({ ok: res.ok, status: res.status }))
      .catch(() => ({ ok: false }));
  } catch {
    return null;
  }
}

/**
 * True when `response` is the site's redirect to a Google "write a review" page — the one thing
 * a review scan produces. Keying off the RESPONSE keeps every site's own redirect rules (and its
 * Place-ID gate) the single source of truth: no redirect, no count.
 * @param {Response} response
 */
export function isGoogleReviewRedirect(response) {
  if (!response || ![301, 302, 303, 307, 308].includes(response.status)) return false;
  const loc = response.headers.get('location');
  if (!loc) return false;
  let u;
  try {
    u = new URL(loc);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  if (host === 'search.google.com' && u.pathname === '/local/writereview') return true;
  if (host === 'g.page' && /^\/r\/[^/]+\/review\/?$/.test(u.pathname)) return true;
  return false;
}

/**
 * Preferred hook: call with the response you are about to return. Counts the scan in the
 * background only when that response redirects to Google's review page, then returns the same
 * response object untouched. Never throws.
 *
 * @param {Request} request
 * @param {Response} response
 * @param {((p: Promise<unknown>) => void) | undefined} waitUntil  ctx.waitUntil / context.waitUntil, bound
 * @param {{ websiteId: string, hosts: readonly string[], endpoint?: string, title?: string, ip?: string,
 *           fetch?: typeof fetch }} opts
 * @returns {Response}
 */
export function countReviewRedirect(request, response, waitUntil, opts) {
  try {
    if (!isGoogleReviewRedirect(response)) return response;
    const p = reviewScan(request, opts);
    if (p && typeof waitUntil === 'function') waitUntil(p);
  } catch {
    // counting must never cost the visitor the redirect
  }
  return response;
}

/**
 * Path-based hook, for code that has no response yet. Counts the scan in the background when the
 * path is a review path. Returns true when a send was scheduled.
 *
 * @param {Request} request
 * @param {((p: Promise<unknown>) => void) | undefined} waitUntil  ctx.waitUntil / context.waitUntil, bound
 * @param {{ websiteId: string, hosts: readonly string[], paths?: readonly string[], endpoint?: string,
 *           title?: string, ip?: string, fetch?: typeof fetch }} opts
 */
export function trackReviewScan(request, waitUntil, opts) {
  try {
    if (!isReviewPath(new URL(request.url).pathname, opts.paths)) return false;
    const p = reviewScan(request, opts);
    if (!p) return false;
    if (typeof waitUntil === 'function') waitUntil(p);
    return true;
  } catch {
    return false;
  }
}
