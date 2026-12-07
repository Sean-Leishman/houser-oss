import test from 'node:test'
import assert from 'node:assert/strict'
import { bookmarkletHref, bookmarkletSource, parseListing } from './bookmarklet.mjs'

const base = { url: 'https://example.com/home/1', host: 'example.com', title: '', pageModel: null, jsonLd: [], nextData: null, meta: {}, scripts: '', text: '' }

test('reads a Rightmove page model', () => {
  const home = parseListing({ ...base, host: 'www.rightmove.co.uk', url: 'https://www.rightmove.co.uk/properties/123#/?channel=RES_LET',
    title: '2 bedroom flat to rent in Glenhill Close, London, N3',
    meta: { 'og:image': 'https://media.rightmove.co.uk/a.jpg' },
    pageModel: { propertyData: { prices: { primaryPrice: '£1,800 pcm', secondaryPrice: '£415 pw' }, address: { displayAddress: 'Glenhill Close, London, N3', outcode: 'N3' },
      location: { latitude: 51.6012, longitude: -0.1923 }, bedrooms: 2, propertySubType: 'Flat', images: [{ url: 'https://media.rightmove.co.uk/b.jpg' }],
      lettings: { letAvailableDate: '01/12/2026', furnishType: 'Unfurnished' }, sizings: [{ unit: 'sqft', minimumSize: 646 }, { unit: 'sqm', minimumSize: 60 }] } } }, '2026-11-29')
  assert.deepEqual(home, { source: 'Rightmove', url: 'https://www.rightmove.co.uk/properties/123', title: '2 bedroom flat to rent in Glenhill Close, London, N3',
    address: 'Glenhill Close, London, N3', coordinates: [-0.1923, 51.6012], price: 1800, currency: 'GBP', kind: 'apartment', bedrooms: 2, areaM2: 60,
    furnished: false, availableFrom: '2026-12-01', image: 'https://media.rightmove.co.uk/b.jpg' })
})

test('reads Rightmove\'s flattened __PAGE_MODEL', () => {
  const data = [{ propertyData: 1 }, { prices: 2, address: 4, location: 7, bedrooms: 10, propertySubType: 11, lettings: 12, buildingId: -1 },
    { primaryPrice: 3 }, '£1,950 pcm', { displayAddress: 5, outcode: 6, incode: -1 }, 'Eastwood Street, London', 'SW16',
    { latitude: 8, longitude: 9 }, 51.419587, -0.144628, 2, 'Flat', { letAvailableDate: 13, furnishType: -1 }, 'Now']
  const home = parseListing({ ...base, host: 'www.rightmove.co.uk', title: '2 bedroom flat for rent in Eastwood Street, London, SW16',
    meta: { 'og:title': 'Check out this 2 bedroom flat for rent on Rightmove' }, pageModel: { data: JSON.stringify(data) } }, '2026-11-29')
  assert.equal(home.title, '2 bedroom flat for rent in Eastwood Street, London, SW16')
  assert.equal(home.address, 'Eastwood Street, London, SW16')
  assert.deepEqual(home.coordinates, [-0.144628, 51.419587])
  assert.deepEqual([home.price, home.bedrooms, home.kind, home.availableFrom], [1950, 2, 'apartment', '2026-11-29'])
})

test('reads whether a listing is let or taken down, and since when if the page says', () => {
  const status = (propertyData) => parseListing({ ...base, pageModel: { propertyData: { prices: { primaryPrice: '£900 pcm' }, ...propertyData } } }, '2026-11-29').status
  assert.equal(status({ status: { published: true, archived: false }, tags: [] }), undefined)
  assert.equal(status({ status: { published: true, archived: false }, tags: ['LET_AGREED'] }), 'let')
  assert.equal(status({ status: { published: false, archived: true }, tags: [] }), 'gone')
  // OpenRent: the pin is on the map element; a let home keeps its page with a dated banner.
  const openrent = parseListing({ ...base, host: 'www.openrent.co.uk', title: 'London - 2 Bed Flat, Norwood, SE19 - To Rent Now for £1,750.00 p/m', mapPin: ['51.42186', '-0.0871804'],
    text: 'Let Agreed - This property is no longer available for rent This property has now been taken off the market (as of Wednesday, 9 September 2026).' }, '2026-11-29')
  assert.deepEqual([openrent.coordinates, openrent.price, openrent.status, openrent.offMarketOn], [[-0.0871804, 51.42186], 1750, 'let', '2026-09-09'])
})

test('turns a weekly rent into a monthly one and reads "Now" as today', () => {
  const home = parseListing({ ...base, pageModel: { propertyData: { prices: { primaryPrice: '£300 pw' }, propertySubType: 'House Share', lettings: { letAvailableDate: 'Now' } } } }, '2026-11-29')
  assert.equal(home.price, 1300)
  assert.equal(home.kind, 'room')
  assert.equal(home.availableFrom, '2026-11-29')
})

test('reads schema.org data, as Zoopla and many agent sites publish', () => {
  const home = parseListing({ ...base, host: 'www.zoopla.co.uk', title: 'Studio to rent in Camden | Zoopla',
    jsonLd: [{ '@context': 'https://schema.org', '@graph': [{ '@type': 'Residence', address: { streetAddress: '1 High St', addressLocality: 'London', postalCode: 'NW1' },
      geo: { latitude: '51.54', longitude: '-0.14' }, floorSize: { value: 300, unitCode: 'FTK' }, image: ['https://img.example/1.jpg'] },
    { '@type': 'Offer', offers: { price: '1,350', priceCurrency: 'GBP' } }] }] }, '2026-11-29')
  assert.equal(home.source, 'Zoopla')
  assert.equal(home.title, 'Studio to rent in Camden')
  assert.deepEqual(home.coordinates, [-0.14, 51.54])
  assert.equal(home.address, '1 High St, London, NW1')
  assert.equal(home.price, 1350)
  assert.equal(home.kind, 'studio')
  assert.equal(home.areaM2, 28)
  assert.equal(home.image, 'https://img.example/1.jpg')
})

test('falls back to coordinates in page scripts and a rent with a period in the text', () => {
  const home = parseListing({ ...base, title: 'Lovely 3 bed house', scripts: 'self.__next_f.push([1,"{\\"lat\\":51.5,\\"name\\":\\"x\\",\\"lng\\":-0.1}"])',
    text: 'Sold nearby for £450,000. This house is £2,100 per month, bills extra.' }, '2026-11-29')
  assert.deepEqual(home.coordinates, [-0.1, 51.5])
  assert.equal(home.price, 2100)
  assert.equal(home.bedrooms, 3)
  assert.equal(home.kind, 'house')
})

test('gives up on a page with no home', () => {
  assert.equal(parseListing({ ...base, text: 'Welcome to our blog' }, '2026-11-29'), null)
})

test('the bookmarklet is valid JavaScript and opens houser', () => {
  const source = bookmarkletSource('https://houser.home.internal')
  assert.doesNotThrow(() => new Function(source))
  assert.match(source, /"https:\/\/houser\.home\.internal"\+'\/\?import='/)
  assert.ok(bookmarkletHref('https://h.example').startsWith('javascript:'))
  assert.equal(decodeURIComponent(bookmarkletHref('https://h.example').slice(11)), bookmarkletSource('https://h.example'))
})
