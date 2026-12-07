// Reads a listing page's HTML on the server into the same raw material the bookmarklet's gather()
// collects in a browser, so server/bookmarklet.mjs parseListing() handles both.
// Used for links you send to the Telegram bot and listings named in your alert emails: one page per
// home, fetched because you asked for it.
import { USER_AGENT } from './cache.mjs'

const MAX_PAGE = 6_000_000

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', pound: '£', euro: '€' }
export const decode = (text) => String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) =>
  name[0] === '#' ? String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)))
    : entities[name.toLowerCase()] ?? whole)

const attribute = (tag, name) => {
  const match = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  return match ? decode(match[2] ?? match[3] ?? match[4]) : null
}

// The JSON object literal starting at text[start] ("{"), by brace matching outside strings.
function objectAt(text, start) {
  let depth = 0, quote = null
  for (let index = start; index < text.length; index++) {
    const char = text[index]
    if (quote) { if (char === '\\') index++; else if (char === quote) quote = null; continue }
    if (char === '"' || char === "'") quote = char
    else if (char === '{') depth++
    else if (char === '}' && --depth === 0) return text.slice(start, index + 1)
  }
  return null
}

export function gatherFromHtml(html, url) {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  const jsonLd = []
  for (const [, attributes, body] of scripts) {
    if (!/application\/ld\+json/i.test(attributes)) continue
    try { jsonLd.push(JSON.parse(body)) } catch {}
  }
  let nextData = null
  const next = scripts.find(([, attributes]) => /id\s*=\s*["']__NEXT_DATA__["']/i.test(attributes))
  try { nextData = next ? JSON.parse(next[2]) : null } catch {}
  let pageModel = null
  const model = /window\.(?:__)?PAGE_MODEL\s*=\s*/.exec(html)
  if (model) { try { pageModel = JSON.parse(objectAt(html, model.index + model[0].length) ?? 'null') } catch {} }

  const meta = {}
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = attribute(tag, 'property') ?? attribute(tag, 'name')
    if (key && !(key in meta)) meta[key] = attribute(tag, 'content')
  }
  const pin = /<[^<>]*\sdata-lat\s*=\s*["']?(-?[\d.]+)[^<>]*\sdata-lng\s*=\s*["']?(-?[\d.]+)/i.exec(html)
  const canonical = [...html.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => tag).find((tag) => /rel\s*=\s*["']?canonical/i.test(tag))
  const body = /<main\b[\s\S]*?<\/main>/i.exec(html)?.[0] ?? /<body\b[\s\S]*<\/body>/i.exec(html)?.[0] ?? html
  const text = decode(body.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
  return {
    url: (canonical && attribute(canonical, 'href')) || url, host: new URL(url).hostname,
    title: decode(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').trim(),
    pageModel, jsonLd, nextData, meta, scripts: scripts.filter(([, attributes]) => !/\bsrc\s*=/i.test(attributes)).map(([, , content]) => content).join('\n').slice(0, 3_000_000),
    text: text.slice(0, 20_000), mapPin: pin ? [pin[1], pin[2]] : null,
  }
}

async function readText(response, maxBytes) {
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > maxBytes) { await reader.cancel(); throw new Error('the page is too large') }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

// One listing page as gatherFromHtml() material. Throws with the HTTP status (error.status) when the
// site answers with an error, e.g. 404/410 for a listing that has been taken down. Rightmove's 410
// page still shows the listing, so a 410 error carries the page as error.page.
export async function fetchListingPage(link, fetchImpl = fetch) {
  const response = await fetchImpl(link, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(20_000) })
  if (!response.ok) {
    const page = response.status === 410 && response.body ? gatherFromHtml(await readText(response, MAX_PAGE), response.url || link) : undefined
    throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status, page })
  }
  return gatherFromHtml(await readText(response, MAX_PAGE), response.url || link)
}

// A parsed listing page (parseListing) as the fields of a stored home.
export function toListing(home) {
  // Houser's rooms count the living room, as Swiss listings do; a UK "2 bed" is 3 rooms.
  const rooms = home.bedrooms != null && home.kind !== 'room' && home.kind !== 'studio' ? home.bedrooms + 1 : undefined
  return { coordinates: home.coordinates, price: home.price, currency: home.currency, title: home.title, address: home.address,
    kind: home.kind, rooms, bedrooms: home.bedrooms, areaM2: home.areaM2, furnished: home.furnished, availableFrom: home.availableFrom, image: home.image,
    listedOn: home.listedOn, sourceUrl: home.url, coordinateAccuracy: 'exact' }
}
