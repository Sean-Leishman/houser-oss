import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readAlerts } from './mail.mjs'

// A Rightmove alert as it arrives: quoted-printable HTML, the home's link cut by a soft line break.
const rightmoveAlert = [
  'Content-Type: multipart/alternative; boundary="b1"', '', '--b1',
  'Content-Transfer-Encoding: quoted-printable', 'Content-Type: text/html; charset="UTF-8"', '',
  '<a style=3D"text-decoration: none;" hr=', 'ef=3D"https://www.rightmove.co.uk/properties/9614=', '3721=3Futm_content=3Dv2-ea=',
  'lertspropertyimage&lid=3Djwhkua4v7fid" >2 bedroom flat</a>', '<a href=3D"https://clicks.rightmove.co.uk/f/a/unsubscribe">Unsubscribe</a>',
  '--b1--', ''].join('\r\n')
const openrentAlert = ['Content-Type: text/plain', '', 'Property ( https://www.openrent.co.uk/3136456 )2 Bed Flat, Norwood, SE19 - £1,750', ''].join('\r\n')

// IMAP's date format: 06-Dec-2026 14:07:27 +0000.
const imapDate = (date) => `${String(date.getUTCDate()).padStart(2, '0')}-${date.toUTCString().slice(8, 11)}-${date.getUTCFullYear()} ${date.toISOString().slice(11, 19)} +0000`

// Just enough of an IMAP server: two unread alerts, uids 7 (from Saturday) and 8 (from just now).
function fakeMailbox() {
  const mailbox = { logins: [], seen: [], messages: { 7: [rightmoveAlert, '06-Dec-2026 14:07:27 +0000'], 8: [openrentAlert, imapDate(new Date())] } }
  mailbox.server = createServer((socket) => {
    socket.write('* OK ready\r\n')
    let pending = ''
    socket.on('data', (chunk) => {
      pending += chunk.toString('latin1')
      let end
      while ((end = pending.indexOf('\r\n')) >= 0) {
        const line = pending.slice(0, end)
        pending = pending.slice(end + 2)
        const [, tag, command] = /^(\S+) (.*)$/.exec(line)
        const fetch = /^UID FETCH (\d+)/.exec(command)
        const store = /^UID STORE (\d+) \+FLAGS \(\\Seen\)$/.exec(command)
        if (command.startsWith('LOGIN')) mailbox.logins.push(command)
        if (command === 'UID SEARCH UNSEEN') socket.write('* SEARCH 7 8\r\n')
        if (fetch) {
          const [raw, date] = mailbox.messages[fetch[1]]
          socket.write(`* 1 FETCH (UID ${fetch[1]} INTERNALDATE "${date}" BODY[] {${Buffer.byteLength(raw, 'latin1')}}\r\n`)
          socket.write(Buffer.from(raw, 'latin1'))
          socket.write(')\r\n')
        }
        if (store) mailbox.seen.push(store[1])
        socket.write(`${tag} OK done\r\n`)
      }
    })
  })
  return mailbox
}

const rightmovePage = `<html><head><title>2 bedroom flat for rent in Kingsknowe Court, Edinburgh</title></head><body><script>window.PAGE_MODEL = ${JSON.stringify({ propertyData: {
  prices: { primaryPrice: '£1,200 pcm' }, location: { latitude: 55.919, longitude: -3.267 }, bedrooms: 2, status: { published: true, archived: false }, tags: [] } })}</script></body></html>`

test('unread alerts in the mailbox become homes; one whose homes couldn’t be read stays unread', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'houser-mail-'))
  const mailbox = fakeMailbox()
  await new Promise((resolve) => mailbox.server.listen(0, '127.0.0.1', resolve))
  try {
    const asked = []
    const fetchImpl = async (url) => {
      asked.push(url)
      return /rightmove/.test(url) ? { ok: true, status: 200, url, body: new Response(rightmovePage).body } : { ok: false, status: 503, url, body: null }
    }
    const result = await readAlerts({ host: '127.0.0.1', port: mailbox.server.address().port, user: 'alerts@example.com', password: 'pa"ss',
      connect: ({ host, port }) => connect(port, host), importOptions: { dir, fetchImpl, pause: 0 } })

    assert.deepEqual(result, { messages: 2, added: 1 })
    assert.deepEqual(asked, ['https://www.rightmove.co.uk/properties/96143721', 'https://www.openrent.co.uk/3136456'], 'only the homes’ own links are opened')
    assert.deepEqual(mailbox.logins, ['LOGIN "alerts@example.com" "pa\\"ss"'])
    assert.deepEqual(mailbox.seen, ['7'])
    const [home] = JSON.parse(await readFile(join(dir, 'rightmove-alerts.json'), 'utf8')).listings
    assert.deepEqual([home.id, home.price, home.firstSeenAt], ['rightmove:96143721', 1200, '2026-12-06T14:07:27.000Z'])
  } finally {
    mailbox.server.close()
    await rm(dir, { recursive: true, force: true })
  }
})
