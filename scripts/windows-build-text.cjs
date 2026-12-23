'use strict'

const { isUtf8 } = require('node:buffer')

function normalizeBuildText(bytes) {
  if (!bytes.includes(13) || bytes.includes(0) || !isUtf8(bytes)) return bytes
  return Buffer.from(bytes.toString('utf8').replace(/\r+\n|\r/g, '\n'))
}

module.exports = { normalizeBuildText }
