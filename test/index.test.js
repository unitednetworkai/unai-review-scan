import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isReviewPath,
  clientIp,
  skipReason,
  buildPayload,
  reviewScan,
  trackReviewScan,
  isGoogleReviewRedirect,
  countReviewRedirect,
  DEFAULT_ENDPOINT,
} from '../src/index.js';

const CHROME =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ID = '00000000-0000-4000-8000-000000000001';
const HOSTS = ['example.com', 'www.example.com'];

function req(url, headers = {}, method = 'GET') {
  return new Request(url, { method, headers: { 'user-agent': CHROME, ...headers } });
}

function fakeFetch() {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response('{"cache":"x"}', { status: 200 });
  };
  fn.calls = calls;
  return fn;
}

test('isReviewPath matches review, resena and reseña in every spelling a printed code produces', () => {
  for (const p of ['/review', '/review/', '/Review', '/resena', '/reseña', '/rese%C3%B1a', '/RESE%C3%91A/', '/es/review', '/es/resena/']) {
    assert.equal(isReviewPath(p), true, p);
  }
});

test('NEGATIVE: isReviewPath refuses look-alike paths', () => {
  for (const p of ['/', '/links', '/reviews', '/review/extra', '/reviewer', '/en/review', '/es/links', '/%E0%A4%A']) {
    assert.equal(isReviewPath(p), false, p);
  }
});

test('clientIp prefers the platform header over the forwarded chain', () => {
  assert.equal(clientIp(new Headers({ 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '9.9.9.9' })), '1.2.3.4');
  assert.equal(clientIp(new Headers({ 'x-nf-client-connection-ip': '5.6.7.8' })), '5.6.7.8');
  assert.equal(clientIp(new Headers({ 'x-forwarded-for': '7.7.7.7, 10.0.0.1' })), '7.7.7.7');
  assert.equal(clientIp(new Headers({})), '');
});

test('a real scan on the production host is counted', () => {
  assert.equal(skipReason(req('https://example.com/review?src=qr'), { hosts: HOSTS }), null);
  assert.equal(skipReason(req('https://www.example.com/review'), { hosts: HOSTS }), null);
});

test('NEGATIVE: previews, workers.dev and localhost are never counted', () => {
  for (const u of [
    'https://site.unitednetworkai.workers.dev/review',
    'https://deploy-preview-3--site.netlify.app/review',
    'http://localhost:4321/review',
    'https://example.com.evil.test/review',
  ]) {
    assert.equal(skipReason(req(u), { hosts: HOSTS }), 'host', u);
  }
});

test('NEGATIVE: Do Not Track and Global Privacy Control record nothing', () => {
  assert.equal(skipReason(req('https://example.com/review', { dnt: '1' }), { hosts: HOSTS }), 'dnt');
  assert.equal(skipReason(req('https://example.com/review', { 'sec-gpc': '1' }), { hosts: HOSTS }), 'gpc');
});

test('NEGATIVE: prefetch, HEAD and a missing user agent are not a scan', () => {
  assert.equal(skipReason(req('https://example.com/review', { 'sec-purpose': 'prefetch' }), { hosts: HOSTS }), 'prefetch');
  assert.equal(skipReason(req('https://example.com/review', { purpose: 'prefetch' }), { hosts: HOSTS }), 'prefetch');
  assert.equal(skipReason(req('https://example.com/review', {}, 'HEAD'), { hosts: HOSTS }), 'method');
  const noUa = new Request('https://example.com/review');
  assert.equal(skipReason(noUa, { hosts: HOSTS }), 'no-user-agent');
});

test('payload carries the visitor ip, user agent, full url and language', () => {
  const r = req('https://example.com/review?src=qr', {
    'cf-connecting-ip': '1.2.3.4',
    'accept-language': 'es-MX,es;q=0.9,en;q=0.8',
    referer: 'https://example.com/links',
  });
  const { type, payload } = buildPayload(r, { websiteId: ID });
  assert.equal(type, 'event');
  assert.deepEqual(payload, {
    website: ID,
    hostname: 'example.com',
    url: 'https://example.com/review?src=qr',
    title: 'Review',
    referrer: 'https://example.com/links',
    userAgent: CHROME,
    language: 'es-MX',
    ip: '1.2.3.4',
  });
  assert.equal('name' in payload, false, 'a pageview, not a custom event');
});

test('an explicit ip (Netlify context.ip) wins over headers', () => {
  const r = req('https://example.com/review', { 'x-forwarded-for': '9.9.9.9' });
  assert.equal(buildPayload(r, { websiteId: ID, ip: '4.4.4.4' }).payload.ip, '4.4.4.4');
});

test('reviewScan posts once to the Umami endpoint with the visitor user agent', async () => {
  const f = fakeFetch();
  const p = reviewScan(req('https://example.com/review'), { websiteId: ID, hosts: HOSTS, fetch: f });
  assert.ok(p);
  assert.deepEqual(await p, { ok: true, status: 200 });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, DEFAULT_ENDPOINT);
  assert.equal(f.calls[0].init.method, 'POST');
  assert.equal(f.calls[0].init.headers['user-agent'], CHROME);
  assert.equal(f.calls[0].body.payload.website, ID);
});

test('NEGATIVE: reviewScan sends nothing for a skipped request', () => {
  const f = fakeFetch();
  assert.equal(reviewScan(req('https://example.com/review', { dnt: '1' }), { websiteId: ID, hosts: HOSTS, fetch: f }), null);
  assert.equal(reviewScan(req('https://preview.example.net/review'), { websiteId: ID, hosts: HOSTS, fetch: f }), null);
  assert.equal(f.calls.length, 0);
});

test('NEGATIVE: a broken Umami can never break the redirect — the promise resolves', async () => {
  const throwing = async () => {
    throw new Error('railway down');
  };
  const p = reviewScan(req('https://example.com/review'), { websiteId: ID, hosts: HOSTS, fetch: throwing });
  assert.deepEqual(await p, { ok: false });
  const syncThrow = () => {
    throw new Error('sync');
  };
  const p2 = reviewScan(req('https://example.com/review'), { websiteId: ID, hosts: HOSTS, fetch: syncThrow });
  assert.deepEqual(await p2, { ok: false });
});

test('NEGATIVE: missing config sends nothing instead of throwing', () => {
  assert.equal(reviewScan(req('https://example.com/review'), {}), null);
  assert.equal(reviewScan(req('https://example.com/review'), { websiteId: ID }), null);
  const f = fakeFetch();
  assert.equal(reviewScan(req('https://example.com/review'), { websiteId: '', hosts: HOSTS, fetch: f }), null);
  assert.equal(f.calls.length, 0, 'an empty website id must never reach Umami');
});

test('trackReviewScan hands the send to waitUntil only on a review path', async () => {
  const f = fakeFetch();
  const waited = [];
  const w = (p) => waited.push(p);
  assert.equal(trackReviewScan(req('https://example.com/links'), w, { websiteId: ID, hosts: HOSTS, fetch: f }), false);
  assert.equal(trackReviewScan(req('https://example.com/rese%C3%B1a'), w, { websiteId: ID, hosts: HOSTS, fetch: f }), true);
  assert.equal(waited.length, 1);
  await Promise.all(waited);
  assert.equal(f.calls.length, 1);
});

test('NEGATIVE: custom paths replace the defaults', () => {
  const f = fakeFetch();
  const opts = { websiteId: ID, hosts: HOSTS, paths: ['/opina'], fetch: f };
  assert.equal(trackReviewScan(req('https://example.com/review'), () => {}, opts), false);
  assert.equal(trackReviewScan(req('https://example.com/opina'), () => {}, opts), true);
});

const GOOGLE = 'https://search.google.com/local/writereview?placeid=ChIJ_test';
const redirect = (loc, status = 302) => new Response(null, { status, headers: { location: loc } });

test('isGoogleReviewRedirect accepts the redirect a review card produces', () => {
  for (const s of [301, 302, 303, 307, 308]) assert.equal(isGoogleReviewRedirect(redirect(GOOGLE, s)), true, String(s));
  assert.equal(isGoogleReviewRedirect(redirect('https://g.page/r/CabcDEF123/review')), true);
});

test('NEGATIVE: isGoogleReviewRedirect refuses everything else', () => {
  assert.equal(isGoogleReviewRedirect(new Response('ok', { status: 200 })), false, '200 page');
  assert.equal(isGoogleReviewRedirect(new Response('ok', { status: 200, headers: { location: GOOGLE } })), false, '200 carrying a location');
  assert.equal(isGoogleReviewRedirect(new Response('x', { status: 201, headers: { location: GOOGLE } })), false, '201 created');
  assert.equal(isGoogleReviewRedirect(new Response('nf', { status: 404 })), false, '404');
  assert.equal(isGoogleReviewRedirect(redirect('/links')), false, 'redirect to /links');
  assert.equal(isGoogleReviewRedirect(redirect('https://example.com/review')), false, 'trailing-slash hop');
  assert.equal(isGoogleReviewRedirect(redirect('http://search.google.com/local/writereview?placeid=x')), false, 'http');
  assert.equal(isGoogleReviewRedirect(redirect('https://search.google.com.evil.test/local/writereview')), false, 'look-alike host');
  assert.equal(isGoogleReviewRedirect(redirect('https://www.google.com/maps/place/x')), false, 'maps page');
  assert.equal(isGoogleReviewRedirect(new Response(null, { status: 302 })), false, 'no location');
  assert.equal(isGoogleReviewRedirect(redirect('::not a url')), false, 'garbage');
  assert.equal(isGoogleReviewRedirect(undefined), false, 'nothing');
});

test('countReviewRedirect counts a Google review redirect and returns the SAME response', async () => {
  const f = fakeFetch();
  const waited = [];
  const res = redirect(GOOGLE);
  const out = countReviewRedirect(req('https://example.com/review?src=qr'), res, (p) => waited.push(p), { websiteId: ID, hosts: HOSTS, fetch: f });
  assert.equal(out, res, 'the visitor gets the untouched 302');
  assert.equal(waited.length, 1);
  await Promise.all(waited);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].body.payload.url, 'https://example.com/review?src=qr');
});

test('NEGATIVE: countReviewRedirect sends nothing for a page, a /links hop or a preview host', () => {
  const f = fakeFetch();
  const waited = [];
  const w = (p) => waited.push(p);
  countReviewRedirect(req('https://example.com/review'), new Response('page'), w, { websiteId: ID, hosts: HOSTS, fetch: f });
  countReviewRedirect(req('https://example.com/review'), redirect('/links'), w, { websiteId: ID, hosts: HOSTS, fetch: f });
  countReviewRedirect(req('https://preview.example.net/review'), redirect(GOOGLE), (p) => waited.push(p), { websiteId: ID, hosts: HOSTS, fetch: f });
  assert.equal(waited.length, 0);
  assert.equal(f.calls.length, 0);
});

test('NEGATIVE: countReviewRedirect never throws, even with no waitUntil or broken options', () => {
  const res = redirect(GOOGLE);
  assert.equal(countReviewRedirect(req('https://example.com/review'), res, undefined, { websiteId: ID, hosts: HOSTS, fetch: fakeFetch() }), res);
  assert.equal(countReviewRedirect(req('https://example.com/review'), res, () => {}, null), res);
  assert.equal(countReviewRedirect(req('https://example.com/review'), res, () => { throw new Error('x'); }, { websiteId: ID, hosts: HOSTS, fetch: fakeFetch() }), res);
});

test('custom paths match whether the site lists them encoded, decoded or with a slash', () => {
  for (const listed of ['/rese%C3%B1a', '/reseña', '/RESE%C3%91A/', '/resen\u0303a']) {
    for (const asked of ['/reseña', '/rese%C3%B1a', '/rese%C3%B1a/']) {
      assert.equal(isReviewPath(asked, [listed]), true, `${asked} vs ${listed}`);
    }
  }
});

test('NEGATIVE: an encoded candidate still refuses look-alikes', () => {
  assert.equal(isReviewPath('/resena', ['/rese%C3%B1a']), false, 'n is not ñ');
  assert.equal(isReviewPath('/rese%C3%B1as', ['/rese%C3%B1a']), false);
  assert.equal(isReviewPath('/review', ['/%E0%A4%A']), false, 'malformed candidate matches nothing');
});
