# unai-review-scan

Counts a scan of a client's `/review` QR code, NFC tag or link in the studio's Umami, **without touching the redirect**.

Every client site answers `/review` (and `/resena`, `/reseña`) with an edge 302 to Google's "write a review" page. No HTML loads, so the browser tracker never ran and every review-card scan was invisible. This package sends one server-side pageview with the visitor's IP and user agent (so the session, device and city match the browser tracker), in the background, and lets the platform answer the 302 exactly as before.

```js
import { trackReviewScan } from 'unai-review-scan';

// Cloudflare Worker
trackReviewScan(request, ctx.waitUntil.bind(ctx), { websiteId: '<umami id>', hosts: ['example.com', 'www.example.com'] });
return env.ASSETS.fetch(request); // the existing _redirects 302, unchanged
```

Never counted: any host not in `hosts` (previews, workers.dev, localhost), `DNT: 1`, `Sec-GPC: 1`, prefetch/prerender, non-GET, no user agent. Umami's own bot filter drops crawlers. A failed send never throws and never delays the redirect.
