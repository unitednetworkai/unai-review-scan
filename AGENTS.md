# unai-review-scan — canonical handoff

**Root:** `/Users/jorge/Desktop/United Network AI/unai-review-scan`
**Repo:** `unitednetworkai/unai-review-scan`, **PUBLIC** (same reason as `unai-game-day`: Netlify, Workers Builds and Actions install it with no credential). Holds only generic edge code and the public Umami endpoint. **Never add client data, website IDs or business facts here** — those live in each site.
**Stack:** plain ESM + JSDoc + `.d.ts`, zero dependencies, no build step, no lockfile.
**Consumers pin an exact commit:** `"unai-review-scan": "github:unitednetworkai/unai-review-scan#<sha>"`. A change reaches a site only when that site bumps the pin. Merge PRs here with a merge commit so pinned PR-head SHAs stay reachable.

## Commands
```bash
npm test    # node --test; 22 tests, 12 NEGATIVE
```

## What it does
**Preferred:** `countReviewRedirect(request, response, waitUntil, { websiteId, hosts, ip? })` — call with the response the site is about to return; it counts only when that response is a 3xx to `https://search.google.com/local/writereview` (or `g.page/r/<id>/review`) and returns the SAME response. The site's own redirect rules and Place-ID gate stay the single source of truth: no Google redirect, no count (a `/review` → `/links` hop is not counted; `/links` is tagged already).
**Path-based fallback:** `trackReviewScan(request, waitUntil, { websiteId, hosts, paths?, ip? })` — on `/review`, `/resena`, `/reseña` (any case, trailing slash, percent-encoded) sends one Umami v3 pageview (`type: event`, no `name`) with `payload.ip` + `payload.userAgent` = the visitor's, handed to `waitUntil`. The caller still returns the platform's own 302, so the Place ID source and every site's review-redirect gate stay as they were.

## Proven 2026-11-28
- Umami v3.1.0 (the deployed version) honours `payload.ip`/`payload.userAgent`: a probe stored `/review`, country US from the forwarded IP, device mobile/iOS, language es-MX. Probe event + session deleted.
- 24 mutants killed (host, DNT, GPC, prefetch, method, no-UA, catch, trailing slash, case, IP priority, explicit IP, UA header, config, path gate, pageview-not-event, 3xx status, https, Google host, g.page, response gate, same-response, /es paths). v1.0.1 (2026-11-28): candidates in `paths` get the same normalisation as the request path (decode, NFC, case, trailing slash). Found in the Tezel rollout, where `paths: ['/rese%C3%B1a']` never matched; 4 more mutants killed. Two survivors are equivalent by design: the `!loc` and `typeof waitUntil` checks are duplicated by the surrounding try/catch.

## Rules
- The published analytics notice v1 promises DNT records nothing — the DNT skip is a legal promise, not a nicety.
- Never await the send before answering the visitor. Railway down must never break a printed review card.
