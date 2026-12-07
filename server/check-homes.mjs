// Is each home still on the market? Opens every listing link in data/ once and records the answer
// as the home's status: 'let' (let agreed) or 'gone' (taken down), and offMarketAt, when a check first
// saw it so: with firstSeenAt, how long the home was on the market. Homes with a status stay in their
// file but are left off the map; one that comes back on the market loses it again.
//
//   npm run homes:check       (once a day is plenty)
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseListing } from './bookmarklet.mjs'
import { dataDir } from './listings.mjs'
import { fetchListingPage } from './listing-page.mjs'

export async function readHomes(file, source) {
  try {
    const data = JSON.parse(await readFile(file, 'utf8'))
    return { ...data, listings: Array.isArray(data.listings) ? data.listings : [] }
  } catch (error) {
    if (error.code === 'ENOENT') return { source, listings: [] }
    throw error
  }
}

export async function writeHomes(file, data) {
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, JSON.stringify(data, null, 2))
  await rename(temporary, file)
}

// What a listing page says: { status } with status null while it's on the market, plus { since } when
// the page dates it (OpenRent does); undefined when the site couldn't be asked (network error, 429,
// 5xx): then the home keeps what it had.
export async function listingStatus(url, { fetchImpl = fetch, today = new Date().toISOString().slice(0, 10) } = {}) {
  let page
  try { page = await fetchListingPage(url, fetchImpl) } catch (error) { return error.status === 404 || error.status === 410 ? { status: 'gone' } : undefined }
  // A taken-down Rightmove listing can redirect to a search page instead of answering 404.
  if (/rightmove\.co\.uk$/.test(new URL(url).hostname) && !/\/properties\/\d+/.test(page.url)) return { status: 'gone' }
  const home = parseListing(page, today)
  return home ? { status: home.status ?? null, since: home.offMarketOn } : undefined
}

export async function checkHomes({ dir = dataDir, fetchImpl = fetch, pause = 3000, log = () => {} } = {}) {
  const result = { checked: 0, let: 0, gone: 0, unknown: 0 }
  const names = (await readdir(dir).catch(() => [])).filter((name) => name.endsWith('.json')).sort()
  for (const name of names) {
    const file = join(dir, name)
    let items
    try { items = (await readHomes(file)).listings } catch { continue }
    for (const item of items) {
      if (!item?.id || !item.sourceUrl || item.status === 'gone') continue
      if (result.checked + result.unknown) await new Promise((resolve) => setTimeout(resolve, pause))
      const answer = await listingStatus(item.sourceUrl, { fetchImpl })
      const status = answer?.status
      if (!answer) { result.unknown++; log(`${item.sourceUrl}: couldn't check`); continue }
      result.checked++
      if (status) result[status]++
      if ((item.status ?? null) !== status) log(`${item.sourceUrl}: ${status ?? 'back on the market'}`)
      // Read the file again and change only this home: the server may have added one meanwhile.
      const data = await readHomes(file)
      const stored = data.listings.find((entry) => entry?.id === item.id)
      if (!stored) continue
      if (status && !stored.status) stored.offMarketAt = answer.since ?? new Date().toISOString()
      if (status) stored.status = status
      else { delete stored.status; delete stored.offMarketAt }
      stored.checkedAt = new Date().toISOString()
      await writeHomes(file, data)
    }
  }
  return result
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await checkHomes({ log: console.log })
  console.log(`checked ${result.checked}: ${result.let} let, ${result.gone} taken down; couldn't check ${result.unknown}`)
}
