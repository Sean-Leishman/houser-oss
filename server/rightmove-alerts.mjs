// Rightmove alert emails -> data/rightmove-alerts.json, an ordinary data file.
//
// Each home in an alert links straight to its page (www.rightmove.co.uk/properties/<id>); the
// email's other links (Email Agent, Unsubscribe, change frequency) go through a click tracker. Only
// property links are taken, so nothing else in the email is ever opened. Each home's page is read
// once, the way the Telegram bot reads a shared link, for the map pin, rent and whether it's let.
//
//   npm run homes:alerts -- <alert.html | listing URL | property id> ...
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseListing } from './bookmarklet.mjs'
import { dataDir } from './listings.mjs'
import { fetchListingPage, toListing } from './listing-page.mjs'
import { readHomes, writeHomes } from './check-homes.mjs'

const SOURCE = 'Rightmove alerts'
const pageOf = (id) => `https://www.rightmove.co.uk/properties/${id}`

// Property ids linked from an alert email (HTML or text), in order, once each.
export const propertyIds = (text) => [...new Set([...String(text).matchAll(/rightmove\.co\.uk\/properties\/(\d+)/g)].map(([, id]) => id))]

// alerts: [{ id, seenAt }], seenAt being when the alert arrived (when the home was first seen).
// A home already taken down is kept too, marked gone: its page still has the pin and the rent.
export async function importAlerts(alerts, { file = join(dataDir, 'rightmove-alerts.json'), fetchImpl = fetch, pause = 3000,
  today = () => new Date().toISOString().slice(0, 10), log = () => {} } = {}) {
  const data = await readHomes(file, SOURCE)
  const known = new Set(data.listings.map((item) => item?.id))
  const result = { added: 0, known: 0, failed: 0 }
  for (const { id, seenAt } of alerts) {
    if (known.has(`rightmove:${id}`)) { result.known++; continue }
    if (result.added + result.failed) await new Promise((resolve) => setTimeout(resolve, pause))
    let page
    try { page = await fetchListingPage(pageOf(id), fetchImpl) } catch (error) { page = error.page; if (!page) { log(`${id}: ${error.message}`); result.failed++; continue } }
    const home = parseListing(page, today())
    if (!home?.coordinates || !home.price || !home.currency) { log(`${id}: no map position or rent on the page`); result.failed++; continue }
    const now = new Date().toISOString()
    data.listings.push({ id: `rightmove:${id}`, ...toListing(home), country: 'GB', sourceUrl: pageOf(id), status: home.status,
      firstSeenAt: seenAt ?? now, addedAt: now, checkedAt: now })
    known.add(`rightmove:${id}`)
    await writeHomes(file, data)
    log(`${id}: ${home.title}${home.status ? ` (${home.status})` : ''}`)
    result.added++
  }
  return result
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  if (!args.length) { console.error('Usage: npm run homes:alerts -- <alert.html | listing URL | property id> ...'); process.exit(1) }
  const texts = await Promise.all(args.map((arg) => /^\d+$/.test(arg) ? pageOf(arg) : /^https?:/.test(arg) ? arg : readFile(arg, 'utf8')))
  const ids = propertyIds(texts.join('\n'))
  console.log(`${ids.length} homes in the alerts`)
  const result = await importAlerts(ids.map((id) => ({ id })), { log: console.log })
  console.log(`added ${result.added}, already there ${result.known}, couldn't read ${result.failed}`)
}
