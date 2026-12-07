// Telegram bot: send it a listing link (Share → Telegram from the Rightmove or Zoopla app) and the
// home is added to houser, the same as Add a home in the browser.
//
// Enabled by HOUSER_TELEGRAM_TOKEN. It only acts for the chats in HOUSER_TELEGRAM_CHATS (comma
// separated ids): anyone can message a bot, so an unknown chat is told its id and nothing else.
// HOUSER_URL is houser's address, for the links in replies.
//
// The bot fetches only the page you sent it, once, as houser (honest User-Agent). When the page
// is missing the rent or the map position, it replies with a link to the filled-in form instead.
import { parseListing } from './bookmarklet.mjs'
import { USER_AGENT } from './cache.mjs'
import { gatherFromHtml } from './listing-page.mjs'

const MAX_PAGE = 6_000_000
const MAX_LINKS = 5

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

const money = (price, currency) => new Intl.NumberFormat('en-GB', { style: 'currency', currency, maximumFractionDigits: 0 }).format(price)

export function createTelegramHandler({ homes, publicUrl, chats, fetchImpl = fetch, today = () => new Date().toISOString().slice(0, 10) }) {
  const linkTo = (path) => `${publicUrl.replace(/\/$/, '')}${path}`

  // A site that refuses houser (Zoopla answers 403) still leaves the shared message's own text,
  // which apps fill with the title and often the rent: start the form from that.
  const finishFromMessage = (link, why, said) => {
    const home = { source: new URL(link).hostname.replace(/^www\./, ''), ...parseListing({ url: link, host: new URL(link).hostname, title: said, text: said }, today()), url: link }
    return `Couldn't open that page (${why}). Finish it here:\n${linkTo(`/?import=${encodeURIComponent(JSON.stringify(home))}`)}`
  }

  async function addFromLink(link, said) {
    let page
    try {
      const response = await fetchImpl(link, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(20_000) })
      if (!response.ok) return finishFromMessage(link, `HTTP ${response.status}`, said)
      page = gatherFromHtml(await readText(response, MAX_PAGE), response.url || link)
    } catch (error) {
      return finishFromMessage(link, error.message, said)
    }
    const home = parseListing(page, today())
    if (!home) return `Found no home on ${link}.`
    const sourceUrl = home.url ?? link
    const existing = await homes.findMine(sourceUrl)
    if (existing) return `Already in houser: ${existing.title}\n${linkTo(`/?home=${encodeURIComponent(existing.id)}`)}`

    const missing = [!home.price && 'the rent', !home.currency && 'the currency', !home.coordinates && 'the map position'].filter(Boolean)
    if (missing.length) return `Couldn't read ${missing.join(' or ')} from that page. Finish it here:\n${linkTo(`/?import=${encodeURIComponent(JSON.stringify(home))}`)}`

    // Houser's rooms count the living room, as Swiss listings do; a UK "2 bed" is 3 rooms.
    const rooms = home.bedrooms != null && home.kind !== 'room' && home.kind !== 'studio' ? home.bedrooms + 1 : undefined
    const listing = await homes.addHome({ coordinates: home.coordinates, price: home.price, currency: home.currency, title: home.title, address: home.address,
      kind: home.kind, rooms, bedrooms: home.bedrooms, areaM2: home.areaM2, furnished: home.furnished, availableFrom: home.availableFrom, image: home.image,
      sourceUrl, coordinateAccuracy: 'exact' })
    if (!listing) return `Couldn't save the home from ${link}.`
    return `Added to houser: ${money(listing.price, listing.currency)}/month · ${listing.title}\n${linkTo(`/?home=${encodeURIComponent(listing.id)}`)}`
  }

  // One incoming message -> the reply texts.
  return async function handle(message) {
    if (!message?.chat) return []
    if (!chats.includes(String(message.chat.id))) return [`This bot only works for its owner. Your chat id is ${message.chat.id}: add it to HOUSER_TELEGRAM_CHATS to use it.`]
    const text = message.text ?? message.caption ?? ''
    const links = [...new Set([...text.matchAll(/https?:\/\/[^\s<>"]+/g)].map(([link]) => link.replace(/[).,]+$/, '')))].slice(0, MAX_LINKS)
    if (!links.length) return ['Send me a listing link from Rightmove, Zoopla, OnTheMarket or an agent’s site and I’ll add it to houser.']
    const replies = []
    const said = links.reduce((rest, link) => rest.replace(link, ' '), text).replace(/\s+/g, ' ').trim()
    for (const link of links) replies.push(await addFromLink(link, said))
    return replies
  }
}

export function startTelegram({ token, ...options }) {
  const api = (method) => `https://api.telegram.org/bot${token}/${method}`
  const handle = createTelegramHandler(options)
  const send = (chatId, text) => fetch(api('sendMessage'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, link_preview_options: { is_disabled: true } }) }).catch(() => {})
  let offset = 0
  const loop = async () => {
    for (;;) {
      try {
        const response = await fetch(`${api('getUpdates')}?timeout=50&offset=${offset}&allowed_updates=${encodeURIComponent('["message"]')}`, { signal: AbortSignal.timeout(65_000) })
        const data = await response.json()
        if (!data.ok) throw new Error(data.description || `HTTP ${response.status}`)
        for (const update of data.result) {
          offset = update.update_id + 1
          try { for (const text of await handle(update.message)) await send(update.message.chat.id, text) }
          catch (error) { process.stderr.write(`telegram: ${error.message}\n`) }
        }
      } catch (error) {
        // Never log the error's URL: it carries the token.
        process.stderr.write(`telegram: ${String(error.message).replaceAll(token, '***')}\n`)
        await new Promise((resolve) => setTimeout(resolve, 10_000))
      }
    }
  }
  loop()
  process.stdout.write('Telegram bot: listening for listing links\n')
}
