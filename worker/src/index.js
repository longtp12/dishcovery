/**
 * Dishcovery link expander: follows a Google Maps short link (maps.app.goo.gl/…) and returns
 * the full google.com/maps URL, which the app can read the place name and coordinates from.
 * Browsers can't do this themselves because Google sends no CORS headers on those redirects.
 *
 * POST { "url": "https://maps.app.goo.gl/…" }  ->  200 { "url": "https://www.google.com/maps/place/…" }
 *
 * Deliberately minimal: only Google short-link hosts, only allowed app origins, nothing logged or stored.
 */

const SHORT_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl'])
const GOOGLE_MAPS = /^(www\.|maps\.)?google\.[a-z.]+$/i
const CONSENT = /^consent\.google\.[a-z.]+$/i
const MAX_HOPS = 6

// Look like a phone browser: Google serves bare fetches (and EU visitors) interstitial pages instead
// of a plain redirect, which used to make expansion fail.
const FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9,vi;q=0.8',
}

/** A Google Maps URL mentioned in a page (meta refresh, canonical/og:url, or anywhere in the HTML). */
function mapsUrlInHtml(html, base) {
  const decode = (s) => s.replace(/&amp;/g, '&').replace(/\\u003d/g, '=').replace(/\\u0026/g, '&').replace(/\\\//g, '/')
  html = decode(html)
  const candidates = [
    html.match(/http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"'>]+)/i)?.[1],
    html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)/i)?.[1],
    html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)/i)?.[1],
    ...(html.match(/https:\/\/(?:www\.|maps\.)?google\.[a-z.]+\/maps[^"'\s<>\\]*/gi) ?? []),
  ]
  for (const c of candidates) {
    if (!c) continue
    try {
      const u = new URL(c.trim(), base)
      if (isGoogleMaps(u)) return u
    } catch {
      // not a URL; try the next one
    }
  }
  return null
}

function corsHeaders(origin, env) {
  const allowed = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)
  if (!origin || !allowed.includes(origin)) return null
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
}

const json = (body, status, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  })

function isShortLink(u) {
  if (u.protocol !== 'https:') return false
  if (u.hostname === 'maps.app.goo.gl') return u.pathname.length > 1
  if (u.hostname === 'goo.gl') return u.pathname.startsWith('/maps/')
  return false
}

const isGoogleMaps = (u) =>
  u.protocol === 'https:' && GOOGLE_MAPS.test(u.hostname) && (u.hostname.startsWith('maps.') || u.pathname.startsWith('/maps'))

/** The URL itself says where the place is (coordinates or a name to search for). */
const saysWhere = (u) =>
  /@-?\d+\.\d+,-?\d+\.\d+/.test(u.pathname) ||
  /!3d-?\d/.test(u.href) ||
  /\/maps\/(place|search)\/[^/@]/.test(u.pathname) ||
  ['q', 'query', 'daddr', 'destination'].some((k) => u.searchParams.get(k))

/**
 * For a URL that only identifies the place (e.g. …/maps?cid=…), its "Name · Address" title, read from the
 * link-preview version of the page Google serves to chat apps.
 */
async function placeTitle(u) {
  const res = await fetch(u.href, {
    headers: { 'User-Agent': 'facebookexternalhit/1.1', 'Accept-Language': 'vi,en;q=0.8' },
  })
  if (!res.ok) return undefined
  const html = (await res.text()).slice(0, 400_000)
  const title = html.match(/<meta[^>]+content="([^"]{1,200})"[^>]+property="og:title"/i)?.[1]
  const clean = title?.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim()
  return clean && clean !== 'Google Maps' ? clean : undefined
}

/** Follows redirects by hand so every hop stays on Google's short-link, consent or Maps hosts. */
async function expand(start) {
  let current = start
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    if (isGoogleMaps(current)) return current.href
    // EU cookie-consent interstitial: the real destination is in its `continue` parameter.
    if (CONSENT.test(current.hostname)) {
      const next = current.searchParams.get('continue')
      if (!next) return null
      current = new URL(next)
      continue
    }
    if (!SHORT_HOSTS.has(current.hostname)) return null
    const res = await fetch(current.href, { method: 'GET', redirect: 'manual', headers: FETCH_HEADERS })
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current)
      continue
    }
    // Some links answer with a page that redirects in HTML/JS instead of a 30x.
    if (res.ok && (res.headers.get('content-type') ?? '').includes('html')) {
      const html = (await res.text()).slice(0, 500_000)
      const found = mapsUrlInHtml(html, current)
      return found ? found.href : null
    }
    return null
  }
  return isGoogleMaps(current) ? current.href : null
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request.headers.get('Origin'), env)

    if (request.method === 'OPTIONS') {
      return cors ? new Response(null, { status: 204, headers: cors }) : new Response(null, { status: 403 })
    }
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors ?? {})
    if (!cors) return json({ error: 'origin_not_allowed' }, 403)

    let input
    try {
      const body = await request.json()
      input = new URL(String(body?.url ?? ''))
    } catch {
      return json({ error: 'invalid_url' }, 400, cors)
    }
    if (!isShortLink(input)) return json({ error: 'not_a_google_maps_short_link' }, 400, cors)

    try {
      const url = await expand(input)
      if (!url) return json({ error: 'could_not_expand' }, 422, cors)
      const title = saysWhere(new URL(url)) ? undefined : await placeTitle(new URL(url)).catch(() => undefined)
      return json(title ? { url, title } : { url }, 200, cors)
    } catch {
      return json({ error: 'upstream_failed' }, 502, cors)
    }
  },
}
