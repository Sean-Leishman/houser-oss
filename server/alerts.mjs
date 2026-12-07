// Listing-site alert emails -> data/<site>-alerts.json, ordinary data files.
//
// Rightmove's and OpenRent's alerts link straight to each home's page; their other links (Email
// Agent, Unsubscribe, manage search) go elsewhere. Only home links are taken, so nothing else in an
// email is ever opened. Each home's page is read once, the way the Telegram bot reads a shared link,
// for the map pin, rent and whether it's already let.
//
//   npm run homes:alerts -- <alert.html | listing URL> ...
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseListing } from './bookmarklet.mjs'
import { USER_AGENT } from './cache.mjs'
import { readHomes, writeHomes } from './check-homes.mjs'
import { dataDir } from './listings.mjs'
import { fetchListingPage, toListing } from './listing-page.mjs'

export const sites = {
  rightmove: { name: 'Rightmove alerts', link: /rightmove\.co\.uk\/properties\/(\d+)/g, page: (id) => `https://www.rightmove.co.uk/properties/${id}` },
  openrent: { name: 'OpenRent alerts', link: /openrent\.co\.uk\/(?:property-to-rent\/[\w-]+\/[\w-]+\/)?(\d+)\b/g, page: (id) => `https://www.openrent.co.uk/${id}` },
}

// The homes an alert email (HTML or text) links to, in order, once each: [{ site, id }].
export function alertHomes(text) {
  const seen = new Set()
  return Object.entries(sites).flatMap(([site, { link }]) => [...String(text).matchAll(link)].map(([, id]) => ({ site, id })))
    .filter(({ site, id }) => !seen.has(`${site}:${id}`) && seen.add(`${site}:${id}`))
}

// Each site's search for a city with houser's filters, opened in the browser, where its own Create
// Alert button saves it to your account: houser can't hold your logins, so you press that once.
// Rightmove wants its id for the place, so houser asks the type-ahead its search box uses, once per city.
export function createAlertSearches({ fetchImpl = fetch } = {}) {
  const regions = new Map()
  const lookup = (city) => fetchImpl(`https://los.rightmove.co.uk/typeahead?query=${encodeURIComponent(city)}&limit=1&exclude=STREET`,
    { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(10_000) })
    .then(async (response) => { const match = response.ok ? (await response.json()).matches?.[0] : null; return match ? `${match.type}^${match.id}` : null })
    .catch(() => null)
  async function rightmoveRegion(city) {
    if (!regions.has(city)) regions.set(city, lookup(city))
    const region = await regions.get(city)
    if (!region) regions.delete(city) // not found or not reachable: ask again next time
    return region
  }
  return async function alertSearches({ city, maxPrice, bedrooms }) {
    const searches = []
    const region = await rightmoveRegion(city)
    if (region) {
      const url = new URL('https://www.rightmove.co.uk/property-to-rent/find.html')
      url.searchParams.set('locationIdentifier', region)
      if (maxPrice) url.searchParams.set('maxPrice', String(maxPrice))
      if (bedrooms) url.searchParams.set('minBedrooms', String(bedrooms))
      searches.push({ name: 'Rightmove', url: url.href })
    }
    const url = new URL(`https://www.openrent.co.uk/properties-to-rent/${encodeURIComponent(city.toLowerCase().replace(/\s+/g, '-'))}`)
    url.searchParams.set('term', city)
    if (maxPrice) url.searchParams.set('prices_max', String(maxPrice))
    if (bedrooms) url.searchParams.set('bedrooms_min', String(bedrooms))
    searches.push({ name: 'OpenRent', url: url.href })
    return searches
  }
}

// alerts: [{ site, id, seenAt }], seenAt being when the alert arrived (when the home was first seen).
// A home already let or taken down is kept too, with its status: its page still has the pin and rent.
// onAdded(home) hears of each home added that is still on the market.
export async function importAlerts(alerts, { dir = dataDir, fetchImpl = fetch, pause = 3000,
  today = () => new Date().toISOString().slice(0, 10), log = () => {}, onAdded = () => {} } = {}) {
  const result = { added: 0, known: 0, failed: 0 }
  for (const { site, id, seenAt } of alerts) {
    const file = join(dir, `${site}-alerts.json`)
    if ((await readHomes(file)).listings.some((item) => item?.id === `${site}:${id}`)) { result.known++; continue }
    if (result.added + result.failed) await new Promise((resolve) => setTimeout(resolve, pause))
    let page
    try { page = await fetchListingPage(sites[site].page(id), fetchImpl) } catch (error) { page = error.page; if (!page) { log(`${site} ${id}: ${error.message}`); result.failed++; continue } }
    const home = parseListing(page, today())
    if (!home?.coordinates || !home.price || !home.currency) { log(`${site} ${id}: no map position or rent on the page`); result.failed++; continue }
    const now = new Date().toISOString()
    // Read just before writing: the server's mail reader and the command line can both be adding.
    const data = await readHomes(file, sites[site].name)
    const item = { id: `${site}:${id}`, ...toListing(home), country: 'GB', sourceUrl: sites[site].page(id), status: home.status,
      offMarketAt: home.offMarketOn, firstSeenAt: seenAt ?? now, addedAt: now, checkedAt: now }
    data.listings.push(item)
    await writeHomes(file, data)
    if (!item.status) await onAdded(item)
    log(`${site} ${id}: ${home.title}${home.status ? ` (${home.status})` : ''}`)
    result.added++
  }
  return result
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  if (!args.length) { console.error('Usage: npm run homes:alerts -- <alert.html | listing URL> ...'); process.exit(1) }
  const texts = await Promise.all(args.map((arg) => /^https?:/.test(arg) ? arg : readFile(arg, 'utf8')))
  const homes = alertHomes(texts.join('\n'))
  console.log(`${homes.length} homes in the alerts`)
  const result = await importAlerts(homes, { log: console.log })
  console.log(`added ${result.added}, already there ${result.known}, couldn't read ${result.failed}`)
}
