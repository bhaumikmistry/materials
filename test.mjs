import test from 'node:test'
import assert from 'node:assert/strict'
import { parseIssue, formSections, isPublicUrl, readPage, formatPrice, firstImage, isGenericImage, localImagePath, shortHash, priceFromStructuredData } from './lib.mjs'

const form = (o) =>
  `### Link\n\n${o.link}\n\n### Status\n\n${o.status}\n\n### Category\n\n${o.category}\n\n### Price\n\n${o.price || '_No response_'}\n\n### Note\n\n${o.note || '_No response_'}\n\n### Photo\n\n${o.photo || '_No response_'}`

test('issue form body is read section by section', () => {
  const p = parseIssue({
    title: 'Cotton throw ',
    labels: [],
    body: form({ link: 'https://shop.example/throw', status: 'Own', category: 'Live', price: '₹3,699', note: 'Warm.' }),
  })
  assert.deepEqual(
    { title: p.title, link: p.link, status: p.status, category: p.category, price: p.price, note: p.note, photo: p.photo },
    { title: 'Cotton throw', link: 'https://shop.example/throw', status: 'own', category: 'live', price: '₹3,699', note: 'Warm.', photo: '' },
  )
})

test('"No response" is treated as empty', () => {
  const f = formSections(form({ link: 'https://a.example/x', status: 'Want', category: 'Eat' }))
  assert.equal(f.price, '')
  assert.equal(f.note, '')
})

test('plain body: first line is the link, the rest is the note, labels carry status', () => {
  const p = parseIssue({
    title: 'Brush pen',
    labels: [{ name: 'own' }, { name: 'work' }],
    body: 'https://shop.example/pen\nWrites like a dream.\nBought in Kyoto.',
  })
  assert.equal(p.link, 'https://shop.example/pen')
  assert.equal(p.status, 'own')
  assert.equal(p.category, 'work')
  assert.equal(p.note, 'Writes like a dream. Bought in Kyoto.')
})

test('a label overrides the form', () => {
  const p = parseIssue({
    title: 'x',
    labels: ['own'],
    body: form({ link: 'https://a.example/x', status: 'Want', category: 'Play' }),
  })
  assert.equal(p.status, 'own')
  assert.equal(p.category, 'play')
})

test('no status anywhere means want, a body that is not a link has no link', () => {
  const p = parseIssue({ title: 'x', labels: [], body: 'just thinking about this one' })
  assert.equal(p.status, 'want')
  assert.equal(p.link, '')
})

test('a pasted photo is found in markdown and html', () => {
  assert.equal(firstImage('![img](https://github.com/user-attachments/assets/abc)'), 'https://github.com/user-attachments/assets/abc')
  assert.equal(firstImage('<img width="1" src="https://github.com/user-attachments/assets/def" />'), 'https://github.com/user-attachments/assets/def')
  assert.equal(firstImage('![img](http://insecure.example/a.png)'), '')
})

test('private and non-web urls are refused', () => {
  for (const bad of ['http://localhost/x', 'http://127.0.0.1/x', 'http://169.254.169.254/latest', 'http://[::1]/x', 'file:///etc/passwd', 'http://intranet/x', 'http://svc.internal/x', 'ftp://a.example/x', 'not a url'])
    assert.equal(isPublicUrl(bad), false, bad)
  for (const ok of ['https://www.muji.com/p/1', 'http://shop.example.co.uk/a?b=1']) assert.equal(isPublicUrl(ok), true, ok)
})

test('picture and price come from the page head, relative urls resolved', () => {
  const html = `<head><meta property="og:image" content="/img/a&amp;b.jpg"><meta property="product:price:amount" content="1,344.50"><meta property="product:price:currency" content="usd"></head>`
  assert.deepEqual(readPage(html, 'https://shop.example/p/1'), { image: 'https://shop.example/img/a&b.jpg', price: '$1,344.50' })
})

test('content before property, twitter fallback, no price', () => {
  const html = `<meta content="https://cdn.example/t.png" name="twitter:image">`
  assert.deepEqual(readPage(html, 'https://shop.example/'), { image: 'https://cdn.example/t.png', price: '' })
})

test('prices format, unknown currencies keep their code, nonsense is dropped', () => {
  assert.equal(formatPrice('3699', 'INR'), '₹3,699')
  assert.equal(formatPrice('16', 'USD'), '$16')
  assert.equal(formatPrice('120', 'CHF'), 'CHF 120')
  assert.equal(formatPrice('free', 'USD'), '')
  assert.equal(formatPrice('0', 'USD'), '')
})

test('a store logo or placeholder is not a product picture', () => {
  assert.equal(isGenericImage('https://m.media-amazon.com/images/G/01/share-icons/previewdoh/amazon.png'), true)
  assert.equal(isGenericImage('https://m.media-amazon.com/images/I/513vJrvGQiL.jpg'), false)
  const html = `<meta property="og:image" content="https://m.media-amazon.com/images/G/01/share-icons/previewdoh/amazon.png">`
  assert.deepEqual(readPage(html, 'https://www.amazon.com/dp/X'), { image: '', price: '' })
})

test('a photo in the form is a deliberate pick, one elsewhere in the body is not', () => {
  const withPhoto = parseIssue({ title: 'x', labels: [], body: form({ link: 'https://a.example/x', status: 'Own', category: 'Play', photo: '![p](https://cdn.example/black.png)' }) })
  assert.equal(withPhoto.pick, 'https://cdn.example/black.png')
  const stray = parseIssue({ title: 'x', labels: [], body: 'https://a.example/x\n![p](https://cdn.example/stray.png)' })
  assert.equal(stray.pick, '')
  assert.equal(stray.photo, 'https://cdn.example/stray.png')
})

test('a picture copy has a stable path, and its address changes when the source does', () => {
  assert.equal(localImagePath(7), 'images/7.webp')
  assert.equal(shortHash('https://a.example/1.png'), shortHash('https://a.example/1.png'))
  assert.notEqual(shortHash('https://a.example/1.png'), shortHash('https://a.example/2.png'))
  assert.equal(shortHash('x').length, 8)
})

test('every picture comes out as the same square with the product centred and padded', async () => {
  const { normalizePicture, CANVAS, BOX } = await import('./picture.mjs')
  const sharp = (await import('sharp')).default
  const blob = async (w, h, bw, bh, bg) =>
    sharp({ create: { width: w, height: h, channels: 3, background: bg } })
      .composite([{ input: { create: { width: bw, height: bh, channels: 3, background: '#cc2200' } }, left: Math.round((w - bw) / 2), top: Math.round((h - bh) / 2) }])
      .png()
      .toBuffer()
  const cases = [
    await blob(600, 400, 300, 40, '#ffffff'), // a wide thin product, lots of white
    await blob(300, 900, 40, 800, '#ffffff'), // a tall thin product filling its frame
    await blob(500, 500, 100, 100, '#f2f2f2'), // small product on a grey backdrop
  ]
  for (const input of cases) {
    const out = await normalizePicture(input)
    const meta = await sharp(out).metadata()
    assert.equal(meta.width, CANVAS)
    assert.equal(meta.height, CANVAS)
    // The red product must fill one side of the box and sit centred, with the white border outside it.
    const { info } = await sharp(out).flatten({ background: '#fff' }).trim({ threshold: 20 }).toBuffer({ resolveWithObject: true })
    assert.ok(Math.max(info.width, info.height) >= BOX - 4 && Math.max(info.width, info.height) <= BOX + 4, `longest side ${Math.max(info.width, info.height)} should be about ${BOX}`)
  }
})

test('a price is read from the structured data of a product page', () => {
  const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`
  assert.equal(priceFromStructuredData(ld({ '@type': 'Product', offers: { '@type': 'Offer', price: '14.9', priceCurrency: 'USD' } })), '$14.90')
  assert.equal(priceFromStructuredData(ld({ '@graph': [{ '@type': 'Product', offers: [{ price: 179.95, priceCurrency: 'USD' }] }] })), '$179.95')
  assert.equal(priceFromStructuredData(ld({ '@type': 'Product', offers: { lowPrice: '1.4', priceCurrency: 'USD' } })), '$1.40')
  assert.equal(priceFromStructuredData('<script type="application/ld+json">{broken</script>'), '')
  assert.equal(priceFromStructuredData('<p>no data</p>'), '')
  assert.equal(readPage(ld({ offers: { price: 2.9, priceCurrency: 'USD' } }) + '<meta property="og:image" content="https://a.example/i.png">', 'https://a.example/').price, '$2.90')
})

test('the year comes from the form, then a label, and is 0 when neither says', () => {
  const body = (year) => `### Link\n\nhttps://a.example/x\n\n### Status\n\nOwn\n\n### Category\n\nWear\n\n### Year\n\n${year}\n\n### Note\n\n_No response_`
  assert.equal(parseIssue({ title: 'x', labels: [], body: body('2025') }).year, 2025)
  assert.equal(parseIssue({ title: 'x', labels: [], body: body('bought in 2024, I think') }).year, 2024)
  assert.equal(parseIssue({ title: 'x', labels: [], body: body('_No response_') }).year, 0)
  assert.equal(parseIssue({ title: 'x', labels: ['2023'], body: body('2025') }).year, 2023)
  assert.equal(parseIssue({ title: 'x', labels: [], body: 'https://a.example/x' }).year, 0)
})
