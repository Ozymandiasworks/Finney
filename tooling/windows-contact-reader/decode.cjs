'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { PNG } = require('pngjs')
const jsQR = require('jsqr')
const { BinaryBitmap, DecodeHintType, HybridBinarizer, QRCodeReader, RGBLuminanceSource } = require('@zxing/library')

async function readQr(image) {
  const file = await fs.open(image, 'r')
  let bytes
  try {
    const stat = await file.stat()
    assert(stat.isFile() && stat.size >= 24 && stat.size <= 20 * 1024 * 1024, 'Unexpected screen image size')
    bytes = await file.readFile()
  } finally { await file.close() }
  assert(bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), 'Expected a PNG screenshot')
  assert(bytes.readUInt32BE(16) * bytes.readUInt32BE(20) <= 16 * 1024 * 1024, 'Unexpected screen dimensions')
  const png = PNG.sync.read(bytes)
  const qr = jsQR(new Uint8ClampedArray(png.data), png.width, png.height, { inversionAttempts: 'dontInvert' })
  let text = qr?.data
  if (!text) {
    // Dense delivery codes can require a second detector at native window size.
    const pixels = new Uint8ClampedArray(png.width * png.height)
    for (let i = 0; i < pixels.length; i++) {
      const offset = i * 4
      pixels[i] = (png.data[offset] + 2 * png.data[offset + 1] + png.data[offset + 2]) / 4
    }
    const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels, png.width, png.height)))
    text = new QRCodeReader().decode(bitmap, new Map([[DecodeHintType.TRY_HARDER, true]])).getText()
  }
  assert(text && text.length <= 2000, 'No readable Finney QR code')
  return text
}

module.exports = { readQr }
