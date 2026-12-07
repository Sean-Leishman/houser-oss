// Listing alerts by email: houser reads a mailbox of its own over IMAP and adds the homes each
// unread alert links to (server/alerts.mjs), then marks the alert read.
//
// Give houser a mailbox that holds only alerts: forward Rightmove's and OpenRent's alerts to it with a
// filter in your own mail. Its password then opens nothing else. Enabled by HOUSER_IMAP_HOST,
// HOUSER_IMAP_USER and HOUSER_IMAP_PASSWORD (for Gmail: imap.gmail.com and an app password).
//
// Plain IMAP over TLS, just the five commands this needs, so houser needs no mail library.
import { connect as tlsConnect } from 'node:tls'
import { alertHomes, importAlerts } from './alerts.mjs'

const MAX_MESSAGES = 25
const quote = (value) => `"${String(value).replace(/[\\"]/g, '\\$&')}"`

// An email as text to find links in: its quoted-printable and base64 parts decoded, or the message as
// it is when it has none. Not both: quoted-printable cuts links (and ids) at soft line breaks.
export function mailText(raw) {
  const parts = []
  for (const [, encoding, body] of raw.matchAll(/Content-Transfer-Encoding:\s*(quoted-printable|base64)[\s\S]*?\r?\n\r?\n([\s\S]*?)(?=\r?\n--|$)/gi)) {
    parts.push(/^q/i.test(encoding)
      ? body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      : Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('latin1'))
  }
  return parts.length ? parts.join('\n') : raw
}

// One IMAP connection: command(text) -> the untagged responses, each { text, literals }.
function imapSession(socket) {
  let buffer = Buffer.alloc(0)
  let wake = () => {}
  let failure = null
  socket.on('data', (chunk) => { buffer = Buffer.concat([buffer, chunk]); wake() })
  socket.on('error', (error) => { failure = error; wake() })
  socket.on('close', () => { failure ??= new Error('the mail server closed the connection'); wake() })
  const more = () => new Promise((resolve, reject) => {
    if (failure) return reject(failure)
    wake = () => (failure ? reject(failure) : resolve())
  })

  // One response line, with any {n} literals it carries.
  async function response() {
    let text = ''
    const literals = []
    for (;;) {
      const end = buffer.indexOf('\r\n')
      if (end < 0) { await more(); continue }
      const line = buffer.subarray(0, end).toString('latin1')
      const size = /\{(\d+)\}$/.exec(line)
      if (size && buffer.length < end + 2 + Number(size[1])) { await more(); continue }
      text += line
      if (!size) { buffer = buffer.subarray(end + 2); return { text, literals } }
      literals.push(buffer.subarray(end + 2, end + 2 + Number(size[1])).toString('latin1'))
      buffer = buffer.subarray(end + 2 + Number(size[1]))
    }
  }

  let count = 0
  return {
    greeting: async () => { const { text } = await response(); if (!/^\* (OK|PREAUTH)/i.test(text)) throw new Error(`mail server: ${text}`) },
    async command(text) {
      const tag = `h${++count}`
      socket.write(`${tag} ${text}\r\n`)
      const untagged = []
      for (;;) {
        const line = await response()
        if (!line.text.startsWith(`${tag} `)) { untagged.push(line); continue }
        // Never echo the command: LOGIN carries the password.
        if (!/^\S+ OK/i.test(line.text)) throw new Error(`mail server refused ${text.split(' ')[0]}: ${line.text.slice(tag.length + 1)}`)
        return untagged
      }
    },
  }
}

// Read the unread alerts once: add their homes, mark each read once its homes are in. One whose homes
// couldn't all be read stays unread for the next round, for a day, then is marked read anyway.
export async function readAlerts({ host, port = 993, user, password, connect = tlsConnect, importOptions = {}, log = () => {} }) {
  const socket = connect({ host, port, servername: host })
  const session = imapSession(socket)
  const result = { messages: 0, added: 0 }
  try {
    await session.greeting()
    await session.command(`LOGIN ${quote(user)} ${quote(password)}`)
    await session.command('SELECT INBOX')
    const uids = (await session.command('UID SEARCH UNSEEN')).flatMap(({ text }) => /^\* SEARCH\b/i.test(text) ? text.split(' ').slice(2).filter(Boolean) : [])
    for (const uid of uids.slice(0, MAX_MESSAGES)) {
      const [message] = await session.command(`UID FETCH ${uid} (INTERNALDATE BODY.PEEK[])`)
      if (!message?.literals.length) continue
      const date = /INTERNALDATE "([^"]+)"/.exec(message.text)?.[1]
      const seenAt = date ? new Date(Date.parse(date.replace(/-/g, ' '))) : new Date()
      const homes = alertHomes(mailText(message.literals[0]))
      const imported = await importAlerts(homes.map((home) => ({ ...home, seenAt: seenAt.toISOString() })), { ...importOptions, log })
      result.messages++
      result.added += imported.added
      if (!imported.failed || Date.now() - seenAt > 86_400_000) await session.command(`UID STORE ${uid} +FLAGS (\\Seen)`)
    }
    await session.command('LOGOUT').catch(() => {})
  } finally {
    socket.destroy()
  }
  return result
}

export function startMail({ every = 10 * 60_000, onAdded, ...options }) {
  let running = false
  const round = async () => {
    if (running) return
    running = true
    try {
      const { messages, added } = await readAlerts({ ...options, importOptions: { onAdded }, log: (line) => process.stdout.write(`mail: ${line}\n`) })
      if (messages) process.stdout.write(`mail: ${messages} alerts read, ${added} homes added\n`)
    } catch (error) {
      process.stderr.write(`mail: ${error.message}\n`)
    } finally { running = false }
  }
  round()
  setInterval(round, every)
  process.stdout.write(`Mail: reading listing alerts from ${options.user}\n`)
}
