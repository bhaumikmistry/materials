/**
 * Everything index.mjs needs that can be tested without the network: reading
 * an issue body, turning scraped meta tags into an image and a price, and
 * deciding whether a URL is safe to fetch from a CI runner.
 */

import { createHash } from 'node:crypto'

export const CATEGORIES = ['live', 'work', 'play', 'eat', 'wear', 'care']
export const STATUSES = ['own', 'want']

const NO_RESPONSE = /^_?no response_?$/i

/**
 * An issue form renders its answers as `### Label` headings, each followed by
 * the value. Returns them keyed by lower cased label.
 */
export function formSections(body) {
  const out = {}
  const parts = (body || '').split(/^###\s+/m).slice(1)
  for (const part of parts) {
    const nl = part.indexOf('\n')
    const label = (nl === -1 ? part : part.slice(0, nl)).trim().toLowerCase()
    const value = (nl === -1 ? '' : part.slice(nl + 1)).trim()
    out[label] = NO_RESPONSE.test(value) ? '' : value
  }
  return out
}

/** First image in a body, markdown or html, as an https url. */
export function firstImage(text) {
  const md = /!\[[^\]]*\]\((https:\/\/[^)\s]+)/.exec(text || '')
  if (md) return md[1]
  const html = /<img[^>]+src="(https:\/\/[^"]+)"/.exec(text || '')
  return html ? html[1] : ''
}

/**
 * Reads an issue into an object. Two shapes are accepted.
 *
 * The issue form: sections named Link, Status, Category, Price, Note, Photo.
 *
 * Plain, for adding something from a phone shortcut: first line is the link,
 * the rest is the note. Status and category then come from labels.
 *
 * Labels win over the form when both are present, because changing a label is
 * the quickest edit there is, and it should not need the body touched too.
 */
export function parseIssue(issue) {
  const body = issue.body || ''
  const labels = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name).toLowerCase())
  const f = formSections(body)
  const isForm = 'link' in f

  let link = ''
  let note = ''
  if (isForm) {
    link = f.link || ''
    note = f.note || ''
  } else {
    const lines = body.split('\n').map((l) => l.trim()).filter(Boolean)
    link = lines[0] || ''
    note = lines.slice(1).join(' ')
  }
  link = /^https?:\/\//i.test(link) ? link.split(/\s/)[0] : ''

  const status =
    STATUSES.find((s) => labels.includes(s)) ||
    STATUSES.find((s) => s === (f.status || '').toLowerCase()) ||
    'want'
  const category =
    CATEGORIES.find((c) => labels.includes(c)) ||
    CATEGORIES.find((c) => c === (f.category || '').toLowerCase()) ||
    ''

  // The year it was added. Written in the form's Year field, or as a label like
  // 2025. With neither, index.mjs falls back to the year the issue was opened.
  const yearLabel = labels.find((l) => /^(19|20)\d{2}$/.test(l))
  const yearField = /\b((?:19|20)\d{2})\b/.exec(f.year || '')
  const year = yearLabel ? Number(yearLabel) : yearField ? Number(yearField[1]) : 0

  return {
    title: issue.title.trim(),
    link,
    status,
    category,
    price: (f.price || '').trim(),
    year,
    note,
    // A photo put in the form's Photo field is a deliberate choice, so it wins.
    // An image found anywhere else in the body is only a fallback.
    pick: firstImage(f.photo),
    photo: firstImage(f.photo) || firstImage(body),
  }
}

/**
 * Only http(s) to a public looking host. The runner fetches whatever link an
 * issue carries, so a literal IP, localhost or an internal name must never get
 * that far. This is a first filter on the text; index.mjs also refuses to
 * follow a redirect to somewhere this would have refused.
 */
export function isPublicUrl(raw) {
  let u
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
  const h = u.hostname.toLowerCase()
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return false
  if (!h.includes('.')) return false
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':')) return false
  return true
}

function metaContent(html, names) {
  for (const name of names) {
    const re = new RegExp(
      `<meta[^>]+(?:property|name)=["']${name}["'][^>]*>|<meta[^>]+content=["'][^"']*["'][^>]+(?:property|name)=["']${name}["'][^>]*>`,
      'i',
    )
    const tag = re.exec(html)
    if (!tag) continue
    const c = /content=["']([^"']*)["']/i.exec(tag[0])
    if (c && c[1].trim()) return decode(c[1].trim())
  }
  return ''
}

function decode(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

const SYMBOL = { USD: '$', INR: '₹', JPY: '¥', EUR: '€', GBP: '£', CAD: 'CA$', AUD: 'A$' }

export function formatPrice(amount, currency) {
  const n = Number(String(amount).replace(/,/g, ''))
  if (!isFinite(n) || n <= 0) return ''
  const sym = SYMBOL[(currency || '').toUpperCase()]
  const digits = n % 1 === 0 ? 0 : 2
  const num = n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: 2 })
  if (sym) return `${sym}${num}`
  return currency ? `${currency.toUpperCase()} ${num}` : ''
}

/**
 * Some stores answer a script with their logo or a stock placeholder in place
 * of the product. Amazon does it with a share icon. A picture like that is no
 * picture, so it is refused and the photo pasted into the issue takes over.
 */
const GENERIC_IMAGES = [/\/share-icons\//i, /\/previewdoh\//i, /\/amazon-logo/i, /\/placeholder/i, /\/default[-_]?image/i]
export function isGenericImage(url) {
  return GENERIC_IMAGES.some((re) => re.test(url || ''))
}

/**
 * Most stores describe the product in a script of structured data, with the
 * price in an offer. That is the same text a search engine reads, so it is a
 * steadier place to find a price than the page's markup.
 */
export function priceFromStructuredData(html) {
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data
    try {
      data = JSON.parse(m[1])
    } catch {
      continue
    }
    const seen = []
    const walk = (n) => {
      if (!n || typeof n !== 'object') return
      if (Array.isArray(n)) return n.forEach(walk)
      if (n.offers) for (const o of [].concat(n.offers)) seen.push(o)
      Object.values(n).forEach(walk)
    }
    walk(data)
    for (const o of seen) {
      const amount = o.price ?? o.lowPrice
      const text = amount === undefined ? '' : formatPrice(amount, o.priceCurrency || '')
      if (text) return text
    }
  }
  return ''
}

/** What a product page says about itself: a picture and, if it shares one, a price. */
export function readPage(html, pageUrl) {
  let image = metaContent(html, ['og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src'])
  if (image) {
    try {
      image = new URL(image, pageUrl).toString()
    } catch {
      image = ''
    }
  }
  const amount = metaContent(html, ['product:price:amount', 'og:price:amount'])
  const currency = metaContent(html, ['product:price:currency', 'og:price:currency'])
  const ok = /^https?:\/\//.test(image) && !isGenericImage(image)
  return { image: ok ? image : '', price: (amount ? formatPrice(amount, currency) : '') || priceFromStructuredData(html) }
}

/** Where a picture's local copy lives, relative to the repo root. */
export const localImagePath = (id) => `images/${id}.webp`

/**
 * A short fingerprint of where a picture came from. It goes on the end of the
 * copy's address, so choosing a different picture for the same object changes
 * the address and nobody is served the old one from a cache.
 */
export const shortHash = (text) => createHash('sha1').update(String(text)).digest('hex').slice(0, 8)
