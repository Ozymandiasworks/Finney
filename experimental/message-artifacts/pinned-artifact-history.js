const path = require('node:path')
const { isProxy } = require('node:util').types
const { createPublicReferenceStore } = require('./public-reference-store')
const { createArtifactStore } = require('./artifact-store')
const { createCommittedMetadataBoundary } = require('./committed-metadata-boundary')

function invalid() { throw new Error('INVALID_HISTORY_OPTIONS') }

function rootPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096 ||
      Buffer.byteLength(value, 'utf8') > 4096 || value.includes('\0') || !path.isAbsolute(value)) invalid()
  if (process.platform === 'win32' &&
      (/^[\\/]{2}[?.][\\/]/.test(value) ||
      !/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(value))) invalid()
  return path.resolve(value)
}

function contains(parent, child) {
  const relative = path.relative(parent, child)
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative))
}

function openPinnedArtifactHistory(options) {
  try {
    if (!options || typeof options !== 'object' || isProxy(options) ||
        Object.getPrototypeOf(options) !== Object.prototype) invalid()
    const fields = Object.getOwnPropertyDescriptors(options)
    const keys = ['referenceRoot', 'artifactRoot', 'network', 'profile', 'snapshotId']
    if (Reflect.ownKeys(fields).length !== keys.length || keys.some(key =>
      !Object.hasOwn(fields, key) || !Object.hasOwn(fields[key], 'value'))) invalid()
    const network = fields.network.value, profile = fields.profile.value, snapshotId = fields.snapshotId.value
    if (!['xec-testnet', 'xec-regtest'].includes(network) ||
        !['client-a', 'client-b'].includes(profile) || typeof snapshotId !== 'string' ||
        snapshotId.length !== 64 || !/^[0-9a-f]{64}$/.test(snapshotId)) invalid()
    const referenceRoot = rootPath(fields.referenceRoot.value), artifactRoot = rootPath(fields.artifactRoot.value)
    if (contains(referenceRoot, artifactRoot) || contains(artifactRoot, referenceRoot)) invalid()
    const references = createPublicReferenceStore({ root: referenceRoot, network, profile })
    const artifacts = createArtifactStore({ root: artifactRoot, network, profile })
    const ids = Object.freeze(references.get(snapshotId).slice())
    const boundary = createCommittedMetadataBoundary(artifacts.inspectCommitted, ids)
    return Object.freeze({ ids, request: boundary.request, close: boundary.close })
  } catch {
    const error = new Error('HISTORY_OPEN_FAILED')
    error.code = 'HISTORY_OPEN_FAILED'
    throw error
  }
}

module.exports = { openPinnedArtifactHistory }
