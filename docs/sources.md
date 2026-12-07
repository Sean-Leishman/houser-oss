# Listing sources

Houser shows the homes in the JSON files in `data/`. It ships no listings and no connectors. `data/` is ignored by Git.

## Add homes in the browser

**Add a home** (in the home list, or the empty list) takes an address, the rent and, optionally, the type, rooms and a link to the listing. It saves to `data/my-homes.json`, a data file like any other below, so you can also edit it by hand. Homes added this way have a **Remove** button on their card. The address is placed approximately, at the street or building the address search found.

## Send a listing from Rightmove, Zoopla or an agent's site

**Add a home** has a **Send to houser** button. Drag it to your browser's bookmarks bar. On a listing page, click the bookmark: it reads that page in your browser (Rightmove's page data, schema.org data, which Zoopla and many agent sites publish, then the page text) and opens houser in a new tab with the form filled in, at the listing's own map pin when the page has one. Check it and press **Add home**.

The bookmark only reads the page you opened, one home per click. It hands the home over in the new tab's address (`?import=…`), so it works behind a sign-in proxy. Weekly rents are converted to monthly (× 52 / 12). Code and tests: `server/bookmarklet.mjs`.

## Send a listing over Telegram (phone)

On a phone, share a listing link to a Telegram bot: in the Rightmove app, **Share → Telegram → your houser bot**. The bot opens that one page, reads it the same way the bookmark does and adds the home, then replies with a link to it. If the page is missing the rent or the map position, or the site refuses houser (Zoopla does), it replies with a link to Add a home filled in from what it has, including the shared message's text. A link already added is not added twice.

Set it up:

1. In Telegram, message **@BotFather**, send `/newbot` and copy the token. Use a bot of its own: Telegram lets only one program read each bot.
2. Set `HOUSER_TELEGRAM_TOKEN` to the token, `HOUSER_TELEGRAM_CHATS` to your Telegram user id (comma separated for more), and `HOUSER_URL` to the address you open houser at, for the links in replies. Message the bot first if you don't know your id: it answers unknown chats with their id and does nothing else.
3. Restart houser. The log says `Telegram bot: listening for listing links`.

Code and tests: `server/telegram.mjs`, `server/listing-page.mjs`.

## Rightmove and OpenRent alert emails

Save a search on Rightmove or OpenRent with email alerts on. Each alert links straight to every home in it (`rightmove.co.uk/properties/<id>`, `openrent.co.uk/<id>`); its other links (Email Agent, Unsubscribe, manage search) are never opened.

**Make the alerts from houser.** For a UK city, **Alerts** at the foot of the home list opens Rightmove's and OpenRent's searches for the city with your rent and rooms filters (houser's rooms count the living room: 3+ rooms is 2+ bedrooms). Check the search there and press its Create Alert button: houser can't save searches to your accounts itself, since that would need your logins. To find the city, houser asks Rightmove's place search once.

**Automatically, from a mailbox.** Make a mailbox for houser alone, and have your own mail forward the alerts to it (in Gmail: a filter on `from:(property@alert.rightmove.co.uk OR searchalert-donotreply@openrent.co.uk)` with *Forward to*). Then set:

| Variable | |
| --- | --- |
| `HOUSER_IMAP_HOST` | e.g. `imap.gmail.com` |
| `HOUSER_IMAP_USER` | the mailbox's address |
| `HOUSER_IMAP_PASSWORD` | its password; for Gmail, an app password |

Every 10 minutes houser reads the unread alerts there, adds their homes and marks each alert read. An alert whose homes couldn't all be read (the site was down) stays unread and is tried again, for a day. The log says `Mail: reading listing alerts from …`. Use a mailbox of its own: its password sits in houser's settings. With the Telegram bot on too (above), each new home that is still on the market is also sent to the bot's chats, with links to it in houser and on its site.

**By hand.** Save an alert as a file (HTML, text or the whole `.eml`), or copy the listing links:

```sh
npm run homes:alerts -- alert.html
npm run homes:alerts -- https://www.openrent.co.uk/3136456
```

Either way houser reads each home's page once, as the Telegram bot does, for the map pin, rent and whether it is already let, and adds it to `data/rightmove-alerts.json` or `data/openrent-alerts.json` with `firstSeenAt` (when the alert arrived) and, from Rightmove, `listedOn` ("Added on"). A home already let or taken down is added too, with its status: both sites keep the page up with the listing on it. A home already in the file is not read again. Pages are read 3 seconds apart.

## Homes that are let or taken down

```sh
npm run homes:check
```

opens the listing link of every home in `data/` once and records the answer as the home's `status`: `let` (let agreed or under offer) or `gone` (taken down: the page answers 404 or 410, or Rightmove unpublished it), and `offMarketAt`: the date the page gives (OpenRent: "taken off the market (as of …)"), else when a check first saw it so. With `firstSeenAt`, that is how long the home stayed on the market, to within the time between checks. Homes with a status stay in their file but are left off the map; one back on the market loses its status on the next check. A site that can't be reached leaves the home as it was. Run it once or twice a day. `GET /api/sources` shows how many homes in each file are unavailable.

Code and tests: `server/alerts.mjs`, `server/mail.mjs`, `server/check-homes.mjs`.

## Import a file

```json
{
  "source": "My list",
  "fetchedAt": "2026-09-25T10:00:00Z",
  "country": "CH",
  "currency": "CHF",
  "listings": [
    {
      "id": "my-list:1",
      "coordinates": [8.5313, 47.3857],
      "price": 2200,
      "title": "2½ rooms near the river",
      "address": "Limmatstrasse 1, 8005 Zürich",
      "kind": "apartment",
      "rooms": 2.5,
      "areaM2": 75,
      "furnished": false,
      "availableFrom": "2026-11-01",
      "image": "https://example.com/photos/1.jpg",
      "sourceUrl": "https://example.com/homes/1",
      "coordinateAccuracy": "exact"
    }
  ]
}
```

File fields:

| Field | Required | Notes |
| --- | --- | --- |
| `listings` | yes | Array of homes |
| `source` | no | Name shown with the homes. Defaults to the file name |
| `fetchedAt` | no | ISO 8601. Defaults to the file's modification time |
| `country` | no | ISO 3166 code for homes without one |
| `currency` | no | ISO 4217 code for homes without one |

Home fields:

| Field | Required | Notes |
| --- | --- | --- |
| `id` | yes | Unique across all files |
| `coordinates` | yes | `[longitude, latitude]` |
| `price` | yes | Monthly rent |
| `currency` | yes, unless set on the file | ISO 4217 |
| `country` | no | ISO 3166 |
| `title`, `address` | no | Text |
| `kind` | no | `room`, `studio`, `apartment` or `house` |
| `rooms`, `bedrooms`, `areaM2` | no | Numbers |
| `furnished` | no | Boolean |
| `availableFrom` | no | `YYYY-MM-DD` |
| `image`, `sourceUrl` | no | https URLs |
| `coordinateAccuracy` | no | `exact` or `approximate` |
| `status` | no | `let` or `gone`: left off the map (set by `npm run homes:check`) |

Homes missing a required field are skipped, as are values of the wrong type. `GET /api/sources` shows what each file gave. Files are read again when they change.

## Write a connector

A connector is a module in `server/sources/` that returns homes in the format above:

```js
export default {
  id: 'example',
  name: 'Example',
  searchUrl: ([west, south, east, north]) => `https://example.com/search?bbox=${west},${south},${east},${north}`,
  async fetch({ onProgress }) {
    return []
  },
}
```

`searchUrl` is optional. Add the connector to `server/sources/index.mjs`, then run `npm run homes:fetch`, or `npm run homes:fetch -- example` for just that one. The homes are saved to `data/example.json`.

Check a source's terms before using it.
