// "Send to houser": a bookmarklet that reads the listing page you have open (Rightmove, Zoopla,
// OnTheMarket, an agent's site…) and opens houser's Add a home form filled in from it.
//
// It runs in your browser, on a page you opened, one home per click: houser never fetches
// listing sites itself. It hands the home over as ?import=… in a new tab rather than POSTing
// it, because a cross-site request from the listing page would carry no login cookie and be
// stopped by the sign-in proxy (and by CORS); a top-level navigation goes through both.
//
// gather() and parseListing() are inlined into the bookmarklet with Function#toString, so each
// must be self-contained: no imports, no references to anything outside its own body.

// Runs on the listing page: collects the raw material, structured data first.
export function gather() {
  const jsonLd = []
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { jsonLd.push(JSON.parse(script.textContent)) } catch {}
  }
  const meta = {}
  for (const tag of document.querySelectorAll('meta[property], meta[name]')) {
    const key = tag.getAttribute('property') || tag.getAttribute('name')
    if (key && !(key in meta)) meta[key] = tag.getAttribute('content')
  }
  let nextData = null
  try { nextData = JSON.parse(document.getElementById('__NEXT_DATA__')?.textContent || 'null') } catch {}
  let pageModel = null
  try { pageModel = JSON.parse(JSON.stringify(window.__PAGE_MODEL ?? window.PAGE_MODEL ?? null)) } catch {}
  const scripts = [...document.querySelectorAll('script:not([src])')].map((script) => script.textContent).join('\n').slice(0, 3_000_000)
  const main = document.querySelector('main') || document.body
  // OpenRent puts the map pin on its map element.
  const pin = document.querySelector('[data-lat][data-lng]')
  return {
    url: document.querySelector('link[rel="canonical"]')?.href || location.href, host: location.hostname, title: document.title,
    pageModel, jsonLd, nextData, meta, scripts, text: (main?.innerText || '').slice(0, 20_000),
    mapPin: pin ? [pin.getAttribute('data-lat'), pin.getAttribute('data-lng')] : null,
  }
}

// Pure: raw page material -> a home for houser's Add a home form, or null when the page has none.
export function parseListing(raw, today) {
  const num = (value) => {
    const n = typeof value === 'number' ? value : parseFloat(String(value ?? '').replace(/[,\s]/g, ''))
    return Number.isFinite(n) ? n : null
  }
  const str = (value) => typeof value === 'string' && value.trim() ? value.replace(/\s+/g, ' ').trim() : null
  const https = (value) => { try { const url = new URL(value); return url.protocol === 'https:' ? url.href : null } catch { return null } }
  const flat = (value) => Array.isArray(value) ? value.flatMap(flat)
    : value && typeof value === 'object' ? [value, ...(Array.isArray(value['@graph']) ? value['@graph'].flatMap(flat) : [])] : []
  const find = (root, test, depth = 0) => {
    if (!root || typeof root !== 'object' || depth > 14) return null
    if (test(root)) return root
    for (const value of Object.values(root)) { const hit = find(value, test, depth + 1); if (hit) return hit }
    return null
  }
  const point = (lat, lon) => {
    const y = num(lat), x = num(lon)
    return y != null && x != null && Math.abs(y) <= 90 && Math.abs(x) <= 180 && (y !== 0 || x !== 0) ? [x, y] : null
  }
  const geoOf = (value) => value && typeof value === 'object' ? point(value.latitude, value.longitude) ?? point(value.lat, value.lng ?? value.lon) : null

  // Rightmove's window.__PAGE_MODEL is {data: "<json array>"}: entry 0 is the model, and every
  // value inside an object or array is the index of another entry (negative: none).
  const unflatten = (list) => {
    const memo = new Map()
    const revive = (index) => {
      if (typeof index !== 'number' || index < 0 || index >= list.length) return null
      if (memo.has(index)) return memo.get(index)
      const value = list[index]
      if (Array.isArray(value)) { const out = []; memo.set(index, out); for (const item of value) out.push(revive(item)); return out }
      if (value && typeof value === 'object') { const out = {}; memo.set(index, out); for (const [key, item] of Object.entries(value)) out[key] = revive(item); return out }
      return value
    }
    return revive(0)
  }
  let model = raw.pageModel
  if (typeof model?.data === 'string') { try { model = unflatten(JSON.parse(model.data)) } catch { model = null } }

  const ld = (raw.jsonLd || []).flatMap(flat)
  const property = model?.propertyData ?? null // Rightmove
  const meta = raw.meta || {}
  const site = String(raw.host || '').replace(/^www\./, '')
  const known = { 'rightmove.co.uk': 'Rightmove', 'zoopla.co.uk': 'Zoopla', 'onthemarket.com': 'OnTheMarket', 'openrent.co.uk': 'OpenRent', 'spareroom.co.uk': 'SpareRoom', 'homegate.ch': 'Homegate', 'immoscout24.ch': 'ImmoScout24' }
  const source = known[site] ?? site

  let coordinates = geoOf(property?.location)
    ?? ld.map((item) => geoOf(item.geo) ?? geoOf(item.address?.geo) ?? geoOf(item.containedInPlace?.geo)).find(Boolean)
    ?? geoOf(find(raw.nextData, geoOf))
    ?? point(meta['place:location:latitude'], meta['place:location:longitude']) ?? point(meta['og:latitude'], meta['og:longitude'])
    ?? (raw.mapPin ? point(raw.mapPin[0], raw.mapPin[1]) : null)
    ?? null
  if (!coordinates) {
    const match = /\\?"(?:latitude|lat)\\?"\s*:\s*\\?"?(-?\d{1,2}\.\d+)[\s\S]{0,300}?\\?"(?:longitude|lng|lon)\\?"\s*:\s*\\?"?(-?\d{1,3}\.\d+)/.exec(raw.scripts || '')
    if (match) coordinates = point(match[1], match[2])
  }

  // Rent per month. Text without a period ("£450,000") is a sale price or noise, so it needs one.
  const symbols = { '£': 'GBP', '€': 'EUR', '$': 'USD', CHF: 'CHF', 'Fr.': 'CHF', GBP: 'GBP', EUR: 'EUR', USD: 'USD' }
  const moneyIn = (text, needPeriod) => {
    const pattern = /(£|€|\$|CHF|Fr\.|GBP|EUR|USD)\s?(\d[\d,.']*)\s*(pcm|p\/m|per calendar month|per month|a month|\/\s?month|\/\s?mo\b|pw|p\/w|pppw|per week|a week|\/\s?week|\/\s?wk)?/gi
    const match = [...String(text || '').matchAll(pattern)].find((found) => !needPeriod || found[3])
    if (!match) return null
    const amount = num(match[2].replace(/'/g, ''))
    if (!amount) return null
    const weekly = /w/i.test(match[3] || '') && !/month/i.test(match[3] || '')
    return { price: Math.round(weekly ? amount * 52 / 12 : amount), currency: symbols[match[1]] ?? symbols[match[1].toUpperCase()] }
  }
  let rent = moneyIn(property?.prices?.primaryPrice, false)
  if (!rent) for (const item of ld) {
    for (const offer of flat(item.offers)) {
      const amount = num(offer.price ?? offer.priceSpecification?.price)
      if (!amount) continue
      const unit = String(offer.priceSpecification?.unitCode ?? offer.priceSpecification?.unitText ?? '')
      rent = { price: Math.round(/WEE|week/i.test(unit) ? amount * 52 / 12 : amount), currency: str(offer.priceCurrency ?? offer.priceSpecification?.priceCurrency) ?? undefined }
      break
    }
    if (rent) break
  }
  rent ??= moneyIn(meta['og:title'], true) ?? moneyIn(meta['og:description'] ?? meta.description, true) ?? moneyIn(raw.title, true) ?? moneyIn(raw.text, true)

  const addressOf = (value) => typeof value === 'string' ? str(value)
    : value && typeof value === 'object' ? [value.streetAddress, value.addressLocality, value.postalCode].map(str).filter(Boolean).join(', ') || null : null
  const postcode = [property?.address?.outcode, property?.address?.incode].map(str).filter(Boolean).join(' ')
  const display = str(property?.address?.displayAddress)
  const address = (display && (postcode && !display.includes(postcode) ? `${display}, ${postcode}` : display)) ?? ld.map((item) => addressOf(item.address)).find(Boolean) ?? null

  const described = [property?.propertySubType, ...ld.map((item) => [].concat(item['@type'] ?? []).join(' ')), meta['og:title'], raw.title].filter(Boolean).join(' ').toLowerCase()
  const kind = /\bstudio\b/.test(described) ? 'studio'
    : /\b(room|house ?share|flat ?share)\b/.test(described) ? 'room'
    : /\b(flat|apartment|maisonette|penthouse|duplex)\b/.test(described) ? 'apartment'
    : /\b(house|terrace|terraced|semi-detached|detached|bungalow|cottage|townhouse)\b/.test(described) ? 'house'
    : undefined

  const bedroomText = /(\d+)\s*-?\s*bed(?:room)?s?\b/i.exec([meta['og:title'], raw.title, meta['og:description']].filter(Boolean).join(' '))
  const bedrooms = num(property?.bedrooms) ?? ld.map((item) => num(item.numberOfBedrooms)).find((value) => value != null) ?? (bedroomText ? num(bedroomText[1]) : null)

  let areaM2 = null
  for (const sizing of property?.sizings ?? []) {
    if (sizing.unit === 'sqm') areaM2 = num(sizing.minimumSize)
    else if (sizing.unit === 'sqft' && areaM2 == null) areaM2 = num(sizing.minimumSize) && num(sizing.minimumSize) * 0.092903
  }
  if (areaM2 == null) for (const item of ld) {
    const size = item.floorSize
    if (size && num(size.value)) { areaM2 = /FTK|ft/i.test(String(size.unitCode ?? size.unitText ?? '')) ? num(size.value) * 0.092903 : num(size.value); break }
  }

  const furnishing = String(property?.lettings?.furnishType ?? meta['og:description'] ?? '').toLowerCase()
  const furnished = /\bunfurnished\b/.test(furnishing) ? false : /\bpart[- ]?furnished\b|furnished or unfurnished/.test(furnishing) ? undefined : /\bfurnished\b/.test(furnishing) ? true : undefined

  const available = str(property?.lettings?.letAvailableDate)
  const dated = available && /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(available)
  const availableFrom = available && /^now$/i.test(available) ? today
    : dated ? `${dated[3]}-${dated[2].padStart(2, '0')}-${dated[1].padStart(2, '0')}` : undefined

  const imageOf = (value) => typeof value === 'string' ? https(value) : Array.isArray(value) ? imageOf(value[0]) : value && typeof value === 'object' ? https(value.url ?? value.contentUrl) : null
  const image = https(property?.images?.[0]?.url) ?? https(meta['og:image']) ?? ld.map((item) => imageOf(item.image)).find(Boolean) ?? undefined

  // The page title, not og:title: Rightmove's og:title is share text ("Check out this…").
  const title = str(String(str(raw.title) ?? meta['og:title'] ?? '').split(/ [|–-] (?=[^|–-]*$)/)[0])?.slice(0, 200) ?? undefined
  const url = https(String(raw.url || '').split('#')[0]) ?? undefined

  // Rightmove's "Added on 01/10/2026" (a reduced listing says "Reduced on" and loses it).
  const added = /^Added on (\d{2})\/(\d{2})\/(\d{4})$/.exec(str(property?.listingHistory?.listingUpdateReason) ?? '')
  const listedOn = added ? `${added[3]}-${added[2]}-${added[1]}` : undefined

  // Rightmove keeps a taken listing's page up: "let agreed" is a tag, a withdrawn one is unpublished or archived.
  // OpenRent keeps it up with a banner that says since when.
  const tags = (property?.tags ?? []).map((tag) => String(tag).toUpperCase())
  const status = property?.status && (property.status.archived || property.status.published === false) ? 'gone'
    : tags.some((tag) => /LET_AGREED|UNDER_OFFER|SOLD_STC/.test(tag)) || /Let Agreed - This property is no longer available/i.test(raw.text || '') ? 'let' : undefined
  const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
  const off = /taken off the market \(as of \w+, (\d{1,2}) (\w+) (\d{4})\)/i.exec(raw.text || '')
  const offMarketOn = off && months.includes(off[2].toLowerCase())
    ? `${off[3]}-${String(months.indexOf(off[2].toLowerCase()) + 1).padStart(2, '0')}-${off[1].padStart(2, '0')}` : undefined

  if (!rent && !coordinates && !address) return null
  const home = { source, url, title, address: address ?? undefined, coordinates: coordinates ?? undefined, price: rent?.price, currency: rent?.currency,
    kind, bedrooms: bedrooms ?? undefined, areaM2: areaM2 ? Math.round(areaM2) : undefined, furnished, availableFrom, listedOn, image, status, offMarketOn }
  return Object.fromEntries(Object.entries(home).filter(([, value]) => value !== undefined && value !== null && value !== ''))
}

// The function the bookmark runs, as source text. The browser supplies houser's address.
export function bookmarkletSource(origin) {
  return `(()=>{const gather=${gather};const parse=${parseListing};`
    + `const home=parse(gather(),new Date().toISOString().slice(0,10));`
    + `if(!home){alert('Houser found no home on this page.');return}`
    + `window.open(${JSON.stringify(origin)}+'/?import='+encodeURIComponent(JSON.stringify(home)),'_blank')})()`
}

export const bookmarkletHref = (origin) => `javascript:${encodeURIComponent(bookmarkletSource(origin))}`
