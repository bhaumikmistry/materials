/**
 * Turns whatever a store or a phone produced into one standard picture: an
 * 800px white square with the product centred in the middle 640px.
 *
 * Photos come with wildly different amounts of empty space around the product
 * (a pencil fills its frame, an eraser is a small thing floating in the
 * middle, some sit on a grey backdrop), so no amount of CSS makes a grid of
 * them line up. Trimming the empty border first, then fitting every product
 * into the same box, does.
 */
import sharp from 'sharp'

export const CANVAS = 800
export const PAD = 80
export const BOX = CANVAS - PAD * 2
/** Bump when the processing changes, so every stored copy is made again. */
export const PICTURE_VERSION = 2

export async function normalizePicture(input) {
  // Transparent pictures are flattened onto white first, so the trim sees the
  // same background the page will.
  // A backdrop that is nearly white, like the pale grey many product shots are
  // taken on, would survive the trim and leave a faint box inside the tile. A
  // small lift turns it pure white, and costs a dark product nothing.
  const flat = sharp(input, { failOn: 'none' }).rotate().flatten({ background: '#ffffff' }).linear(1.06, 0)

  // Trim the uniform border. A photo with no uniform border, or one that would
  // be trimmed to nothing, is used whole.
  let source = flat
  try {
    const { data, info } = await flat.clone().trim({ threshold: 14 }).toBuffer({ resolveWithObject: true })
    if (info.width >= 40 && info.height >= 40) source = sharp(data)
  } catch {}

  return source
    .resize({ width: BOX, height: BOX, fit: 'contain', background: '#ffffff' })
    .extend({ top: PAD, bottom: PAD, left: PAD, right: PAD, background: '#ffffff' })
    .webp({ quality: 85 })
    .toBuffer()
}
