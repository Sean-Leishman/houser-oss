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

// alerts: [{ site, id, seenAt }], seenAt being when the alert arrived (when the home was first seen).
// A home already let or taken down is kept too, with its status: its page still has the pin and rent.
export async function importAlerts(alerts, { dir = dataDir, fetchImpl = fetch, pause = 3000,
  today = () => new Date().toISOString().slice(0, 10), log = () => {} } = {}) {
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
    data.listings.push({ id: `${site}:${id}`, ...toListing(home), country: 'GB', sourceUrl: sites[site].page(id), status: home.status,
      offMarketAt: home.offMarketOn, firstSeenAt: seenAt ?? now, addedAt: now, checkedAt: now })
    await writeHomes(file, data)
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
