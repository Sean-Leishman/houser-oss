import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkHomes } from './check-homes.mjs'
import { alertHomes, createAlertSearches, importAlerts } from './alerts.mjs'

// One home card from a Rightmove alert, as the email has it (tracker tokens shortened).
const card = (id, price, address) => `
  <a style="text-decoration: none;" href="https://www.rightmove.co.uk/properties/${id}?utm_content=v2-ealertspropertyimage&lid=jwhkua4v7fid" ></a>
  <a style="display: block;" href="https://www.rightmove.co.uk/properties/${id}?utm_content=v2-ealertspropertyimage&lid=mdx6dau1o0jh" >
    <img src="https://media.rightmove.co.uk/dir/crop/10:9-16:9/property-photo/be6c05978/${id}/be6c0597_max_296x197.jpeg" alt="image"
  </a>
  <div>${price}</div>
  <a style="text-decoration: none; color: #11828D;" href="https://www.rightmove.co.uk/properties/${id}?utm_content=v2-ealertspropertyimage&lid=620wqd42g3vi" >2 bedroom flat to rent</a>
  <td>${address}</td>
  <a href="https://clicks.rightmove.co.uk/f/a/emailagent~~/AAAHahA~/token">Email Agent</a> <a href="tel:0131 381 1603">Call: 0131 381 1603</a>`
const alert = `<a href="https://clicks.rightmove.co.uk/f/a/logo~~/AAAHahA~/token">Rightmove</a>
  ${card('96143721', '£1,200 pcm', 'Kingsknowe Court, Edinburgh, EH14 2JT')}${card('96140814', '£993 pcm', 'Flat 8, 4 Nova Scotia Place, Edinburgh')}
  <a href="https://clicks.rightmove.co.uk/f/a/unsubscribe~~/AAAHahA~/token">Unsubscribe from this alert</a>`
// An OpenRent alert, as its text part has it.
const openrentAlert = `View All New Properties ( https://www.openrent.co.uk/properties-to-rent/london?term=London&area=13&prices_max=1800&bedrooms_min=2 )
Property ( https://www.openrent.co.uk/3136456 )2 Bed Flat, Norwood, SE19 - £1,750 ( https://www.openrent.co.uk/3136456 )View Property → ( https://www.openrent.co.uk/3136456 )
Update Saved Search ( https://www.openrent.co.uk/savedsearch/manage )`

// An OpenRent page let agreed on a given day.
const openrentLet = `<html><head><title>London - 2 Bed Flat, Norwood, SE19 - To Rent Now for £1,750.00 p/m</title></head><body><main>
  <h3>Let Agreed - This property is no longer available for rent</h3><p>This property has now been taken off the market (as of Wednesday, 9 September 2026).</p>
  <div id="map" data-lat="51.42186" data-lng="-0.0871804"></div></main></body></html>`

// A Rightmove listing page: the page model the site embeds, as gatherFromHtml reads it.
const page = (id, extra = {}) => `<html><head><title>2 bedroom flat for rent in Somewhere, Edinburgh</title></head><body><script>window.PAGE_MODEL = ${JSON.stringify({ propertyData: {
  prices: { primaryPrice: '£993 pcm' }, address: { displayAddress: `${id} Street, Edinburgh` }, location: { latitude: 55.95, longitude: -3.19 },
  bedrooms: 2, propertySubType: 'Flat', status: { published: true, archived: false }, tags: [], listingHistory: { listingUpdateReason: 'Added on 01/12/2026' }, ...extra } })}</script></body></html>`
const removed = (id) => ({ status: 410, html: page(id, { status: { published: false, archived: true } }) })

function fakeSite(pages) {
  const asked = []
  const fetchImpl = async (url) => {
    asked.push(url)
    const answer = pages[url]
    if (answer instanceof Error) throw answer
    if (typeof answer === 'number') return { ok: false, status: answer, url, body: null }
    if (answer.status) return { ok: false, status: answer.status, url, body: new Response(answer.html).body }
    return { ok: true, status: 200, url, body: new Response(answer).body }
  }
  return { asked, fetchImpl }
}
const url = (id) => `https://www.rightmove.co.uk/properties/${id}`

test('an alert gives its homes, and none of its other links', () => {
  assert.deepEqual(alertHomes(alert + openrentAlert), [{ site: 'rightmove', id: '96143721' }, { site: 'rightmove', id: '96140814' }, { site: 'openrent', id: '3136456' }])
})

test('homes from alerts are read from their pages once and stored with their status and dates, taken-down ones too', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'houser-alerts-'))
  try {
    const file = join(dir, 'rightmove-alerts.json')
    const site = fakeSite({ [url(1)]: page(1), [url(2)]: page(2, { tags: ['LET_AGREED'] }), [url(3)]: page(3, { location: null }), [url(4)]: 503, [url(5)]: removed(5) })
    const seen = (id) => ({ site: 'rightmove', id, seenAt: '2026-12-01T09:00:00Z' })
    const told = []
    assert.deepEqual(await importAlerts(['1', '2', '3', '4', '5'].map(seen), { dir, fetchImpl: site.fetchImpl, pause: 0, onAdded: (home) => told.push(home.id) }),
      { added: 3, known: 0, failed: 2 })
    assert.deepEqual(told, ['rightmove:1'], 'only homes still on the market are announced')
    const stored = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(stored.source, 'Rightmove alerts')
    assert.deepEqual(stored.listings.map((item) => [item.id, item.price, item.rooms, item.sourceUrl, item.status, item.firstSeenAt, item.listedOn]),
      [['rightmove:1', 993, 3, url(1), undefined, '2026-12-01T09:00:00Z', '2026-12-01'], ['rightmove:2', 993, 3, url(2), 'let', '2026-12-01T09:00:00Z', '2026-12-01'],
        ['rightmove:5', 993, 3, url(5), 'gone', '2026-12-01T09:00:00Z', '2026-12-01']])

    // The next alert repeats a home: its page isn't read again.
    site.asked.length = 0
    assert.deepEqual(await importAlerts(['1', '4'].map(seen), { dir, fetchImpl: site.fetchImpl, pause: 0 }), { added: 0, known: 1, failed: 1 })
    assert.deepEqual(site.asked, [url(4)])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('the check marks homes let or taken down and when, clears a home back on the market, and keeps homes added meanwhile', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'houser-check-'))
  try {
    const file = join(dir, 'my-homes.json')
    const home = (id, extra) => ({ id, coordinates: [-3.19, 55.95], price: 993, currency: 'GBP', sourceUrl: url(id), ...extra })
    await writeFile(file, JSON.stringify({ source: 'My homes', listings: [home(1), home(2), home(3), home(4, { status: 'let' }), home(5), home(6, { status: 'gone' }), { id: 'mine:7', price: 1 },
      home(9, { sourceUrl: 'https://www.openrent.co.uk/3136456' })] }))
    const openrent = 'https://www.openrent.co.uk/3136456'
    const pages = { [url(1)]: page(1), [url(2)]: page(2, { tags: ['LET_AGREED'] }), [url(3)]: 410, [url(4)]: page(4), [url(5)]: new Error('network down'), [openrent]: openrentLet }
    const site = fakeSite(pages)
    // A home added in the browser while the check is running.
    const fetchImpl = async (address) => {
      if (address === url(3)) {
        const data = JSON.parse(await readFile(file, 'utf8'))
        await writeFile(file, JSON.stringify({ ...data, listings: [...data.listings, home(8)] }))
      }
      return site.fetchImpl(address)
    }
    assert.deepEqual(await checkHomes({ dir, fetchImpl, pause: 0 }), { checked: 5, let: 2, gone: 1, unknown: 1 })
    assert.ok(!site.asked.includes(url(6)), 'a home taken down is not asked about again')
    const stored = JSON.parse(await readFile(file, 'utf8')).listings
    assert.deepEqual(stored.map((item) => [item.id, item.status]),
      [[1, undefined], [2, 'let'], [3, 'gone'], [4, undefined], [5, undefined], [6, 'gone'], ['mine:7', undefined], [9, 'let'], [8, undefined]])
    assert.ok(stored[0].checkedAt && !stored[4].checkedAt)
    assert.deepEqual(stored.map((item) => Boolean(item.offMarketAt)), [false, true, true, false, false, false, false, true, false],
      'off the market since this check; not for a home back on it, nor one whose date nobody saw')
    assert.equal(stored[7].offMarketAt, '2026-09-09', 'the date the page gives, when it gives one')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('alert searches open each site with the city and filters; Rightmove is left out until its place lookup answers', async () => {
  let up = false
  const asked = []
  const fetchImpl = async (url) => {
    asked.push(url)
    if (!up) throw new Error('network down')
    return new Response(JSON.stringify({ matches: [{ id: '475', type: 'REGION', displayName: 'Edinburgh' }] }))
  }
  const searches = createAlertSearches({ fetchImpl })
  assert.deepEqual((await searches({ city: 'Edinburgh', maxPrice: 1200, bedrooms: 2 })).map((search) => search.name), ['OpenRent'])
  up = true
  assert.deepEqual(await searches({ city: 'Edinburgh', maxPrice: 1200, bedrooms: 2 }), [
    { name: 'Rightmove', url: 'https://www.rightmove.co.uk/property-to-rent/find.html?locationIdentifier=REGION%5E475&maxPrice=1200&minBedrooms=2' },
    { name: 'OpenRent', url: 'https://www.openrent.co.uk/properties-to-rent/edinburgh?term=Edinburgh&prices_max=1200&bedrooms_min=2' }])
  await searches({ city: 'Edinburgh' })
  assert.equal(asked.length, 2, 'the place is looked up once it is found, not every time')
})
