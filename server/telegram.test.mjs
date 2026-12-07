import test from 'node:test'
import assert from 'node:assert/strict'
import { gatherFromHtml } from './listing-page.mjs'
import { createTelegramHandler, newHomeMessage } from './telegram.mjs'

const rightmove = `<!doctype html><html><head><title>2 bedroom flat to rent in Ballards Lane, London, N3 - Rightmove</title>
<meta property="og:title" content="2 bedroom flat to rent in Ballards Lane, London, N3">
<meta property="og:image" content="https://media.rightmove.co.uk/x.jpg?a=1&amp;b=2">
<link rel="canonical" href="https://www.rightmove.co.uk/properties/999">
<script>window.PAGE_MODEL = {"propertyData":{"prices":{"primaryPrice":"£1,950 pcm"},"address":{"displayAddress":"Ballards Lane, London, N3"},
"location":{"latitude":51.6035,"longitude":-0.1935},"bedrooms":2,"propertySubType":"Flat","text":{"description":"A {lovely} flat"},"images":[],
"lettings":{"letAvailableDate":"Now","furnishType":"Furnished"},"sizings":[]}}
</script></head><body><main><h1>Flat &pound;1,950 pcm</h1></main></body></html>`

test('reads a listing page on the server like the bookmarklet does in a browser', () => {
  const page = gatherFromHtml(rightmove, 'https://www.rightmove.co.uk/properties/999?share=1')
  assert.equal(page.url, 'https://www.rightmove.co.uk/properties/999')
  assert.equal(page.host, 'www.rightmove.co.uk')
  assert.equal(page.pageModel.propertyData.location.latitude, 51.6035)
  assert.equal(page.pageModel.propertyData.text.description, 'A {lovely} flat')
  assert.equal(page.meta['og:image'], 'https://media.rightmove.co.uk/x.jpg?a=1&b=2')
  assert.equal(page.text, 'Flat £1,950 pcm')
})

function setup(html, { status = 200, mine = null } = {}) {
  const added = []
  const homes = {
    findMine: async () => mine,
    addHome: async (input) => { added.push(input); return { id: 'mine:1', title: input.title, price: input.price, currency: input.currency } },
  }
  const fetchImpl = async (url) => ({ ok: status === 200, status, url, body: new Response(html).body })
  const handle = createTelegramHandler({ homes, publicUrl: 'https://houser.test/', chats: ['42'], fetchImpl, today: () => '2026-11-29' })
  return { handle, added }
}

test('adds a home from a shared link', async () => {
  const { handle, added } = setup(rightmove)
  const replies = await handle({ chat: { id: 42 }, text: 'Look at this https://www.rightmove.co.uk/properties/999?utm=app' })
  assert.deepEqual(replies, ['Added to houser: £1,950/month · 2 bedroom flat to rent in Ballards Lane, London, N3\nhttps://houser.test/?home=mine%3A1'])
  assert.equal(added[0].rooms, 3)
  assert.equal(added[0].coordinateAccuracy, 'exact')
  assert.deepEqual(added[0].coordinates, [-0.1935, 51.6035])
  assert.equal(added[0].sourceUrl, 'https://www.rightmove.co.uk/properties/999')
})

test('ignores chats that are not allowed, telling them their id', async () => {
  const { handle, added } = setup(rightmove)
  const [reply] = await handle({ chat: { id: 7 }, text: 'https://www.rightmove.co.uk/properties/999' })
  assert.match(reply, /chat id is 7/)
  assert.equal(added.length, 0)
})

test('skips a home already added', async () => {
  const { handle, added } = setup(rightmove, { mine: { id: 'mine:0', title: 'Flat' } })
  const [reply] = await handle({ chat: { id: 42 }, text: 'https://www.rightmove.co.uk/properties/999' })
  assert.match(reply, /^Already in houser: Flat/)
  assert.equal(added.length, 0)
})

test('links to the filled-in form when the page has no map position', async () => {
  const { handle, added } = setup('<html><head><title>3 bed house, £2,100 pcm</title></head><body>Nice</body></html>')
  const [reply] = await handle({ chat: { id: 42 }, text: 'https://agent.example/homes/3' })
  assert.match(reply, /^Couldn't read the map position from that page\. Finish it here:\nhttps:\/\/houser\.test\/\?import=/)
  assert.equal(JSON.parse(decodeURIComponent(reply.split('?import=')[1])).price, 2100)
  assert.equal(added.length, 0)
})

test('starts the form from the message text when the page will not open; explains itself without a link', async () => {
  const { handle } = setup('', { status: 403 })
  const [reply] = await handle({ chat: { id: 42 }, text: '2 bed flat to rent, £1,800 pcm https://www.zoopla.co.uk/to-rent/details/1' })
  assert.match(reply, /^Couldn't open that page \(HTTP 403\)\. Finish it here:\n/)
  const home = JSON.parse(decodeURIComponent(reply.split('?import=')[1]))
  assert.deepEqual([home.source, home.url, home.price, home.kind], ['Zoopla', 'https://www.zoopla.co.uk/to-rent/details/1', 1800, 'apartment'])
  assert.match((await handle({ chat: { id: 42 }, text: 'hello' }))[0], /^Send me a listing link/)
})

test('a new home from an alert is announced with links to it in houser and on its site', () => {
  assert.equal(newHomeMessage({ id: 'openrent:3136456', price: 1750, currency: 'GBP', title: '2 Bed Flat, Norwood, SE19', sourceUrl: 'https://www.openrent.co.uk/3136456' }, 'https://houser.test/'),
    'New home: £1,750/month · 2 Bed Flat, Norwood, SE19\nhttps://houser.test/?home=openrent%3A3136456\nhttps://www.openrent.co.uk/3136456')
})
