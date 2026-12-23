const { createAppDocumentAdmission } = require('./app-document')
const { createPaidSendAdmission } = require('./paid-send-admission')
const {
  operationId,
  validatePrepared,
  validReservedOutpoints,
  isDigest: isOperationId,
} = require('./paid-send-journal.cjs')
const channels = require('./paid-send-channels')

const nextPhase = new Map([
  [undefined, ['prepared', 'exported']],
  ['exported', ['delivered']],
  ['prepared', ['submission-unknown', 'canceling']],
  ['submission-unknown', ['paid']],
  ['paid', ['delivered']],
  ['delivered', ['complete']],
  ['canceling', ['canceled']],
])

function keySuffix(owner, key) {
  const prefix = 'paid-send/' + owner + '/'
  if (typeof key === 'string' && key.startsWith(prefix)) {
    const suffix = key.slice(prefix.length)
    if (suffix === 'pending' || isOperationId(suffix)) return suffix
  }
  throw new Error('Invalid paid-send record key')
}

function validPendingIds(value) {
  return Array.isArray(value) &&
    Array.from(value).every(isOperationId) &&
    new Set(value).size === value.length
}

function walletInputsKey(wallet) {
  return 'paid-send-wallet/' + wallet + '/unresolved'
}

async function readWalletClaims(store, wallet) {
  const claims = await store.get(walletInputsKey(wallet))
  if (claims === undefined) return []
  if (!Array.isArray(claims) ||
    !Array.from(claims).every(claim =>
      claim && isOperationId(claim.owner) && isOperationId(claim.id) &&
      validReservedOutpoints(claim.outpoints),
    ) ||
    new Set(claims.map(claim => claim.id)).size !== claims.length) {
    throw new Error('Invalid stored wallet payment claims')
  }
  return claims
}

async function updateWalletClaims(store, { owner, wallet }, previous, record) {
  if (!['submission-unknown', 'exported', 'complete'].includes(record.phase)) return
  const claims = await readWalletClaims(store, wallet)
  const existing = claims.find(claim => claim.id === record.id)
  let value
  if (record.phase !== 'complete') {
    const outpoints = record.send.history.spentOutpointIds
    if (!validReservedOutpoints(outpoints)) return
    if (existing) throw new Error('Wallet payment claim already exists')
    const claimed = new Set(claims.flatMap(claim => claim.outpoints.map(id => id.toLowerCase())))
    if (outpoints.some(id => claimed.has(id.toLowerCase()))) {
      throw new Error('Wallet input already belongs to an unresolved payment')
    }
    value = [...claims, { owner, id: record.id, outpoints }]
  } else {
    if (!existing) return
    if (existing.owner !== owner) throw new Error('Wallet payment claim owner changed')
    // An offline funding snapshot can outlive the payment that spent it.
    if (previous.send.offlineFeeSats !== undefined) return
    value = claims.filter(claim => claim.id !== record.id)
  }
  return { type: 'put', key: walletInputsKey(wallet), value }
}

async function writeRecords(store, admission, operations, assertOwner) {
  const { owner } = admission
  if (!Array.isArray(operations) || operations.length < 1 || operations.length > 2 ||
    operations.some(operation => !operation || operation.type !== 'put')) {
    throw new Error('Invalid paid-send write')
  }
  const [recordWrite, indexWrite] = operations
  const id = keySuffix(owner, recordWrite.key)
  const record = recordWrite.value
  if (id === 'pending' || !record || record.id !== id || record.owner !== owner) {
    throw new Error('Invalid paid-send record identity')
  }
  const previous = await store.get(recordWrite.key)
  const phase = record.phase
  if (!nextPhase.get(previous?.phase)?.includes(phase) ||
    (phase === 'canceling' && previous.send?.reservationVersion !== 1)) {
    throw new Error('Invalid paid-send phase change')
  }
  const terminal = phase === 'complete' || phase === 'canceled'
  if (terminal) {
    if (Object.keys(record).length !== 3) throw new Error('Invalid completed paid-send record')
  } else {
    validatePrepared(record.send)
    if (!previous && (phase === 'exported') !== (record.send.offlineFeeSats !== undefined))
      throw new Error('Invalid offline payment phase')
    if (Object.keys(record).length !== 4 || operationId(owner, record.send.envelope) !== id ||
      (previous && JSON.stringify(previous.send) !== JSON.stringify(record.send))) {
      throw new Error('Invalid paid-send record payload')
    }
  }

  const indexKey = 'paid-send/' + owner + '/pending'
  const pending = (await store.get(indexKey)) ?? []
  if (!validPendingIds(pending) || pending.includes(id) !== Boolean(previous)) {
    throw new Error('Invalid stored paid-send index')
  }
  const changesIndex = !previous || terminal
  if (changesIndex) {
    const next = !previous ? [...pending, id] : pending.filter(saved => saved !== id)
    if (!indexWrite || indexWrite.key !== indexKey || !validPendingIds(indexWrite.value) ||
      next.length !== indexWrite.value.length ||
      !next.every((saved, index) => saved === indexWrite.value[index])) {
      throw new Error('Invalid paid-send index change')
    }
  } else if (indexWrite) {
    throw new Error('Unexpected paid-send index change')
  }

  const walletUpdate = await updateWalletClaims(store, admission, previous, record)
  assertOwner()
  if (walletUpdate) await store.batch([...operations, walletUpdate])
  else if (changesIndex) await store.batch(operations)
  else await store.put(recordWrite.key, record)
}

function registerPaidSendIpc({ ipcMain, getWebContents, appUrl, openStore }) {
  const isAdmitted = createAppDocumentAdmission({ getWebContents, appUrl })
  const admission = createPaidSendAdmission()
  let pending = Promise.resolve()
  let store
  let closing = false
  let closeAttempt

  const assertFrame = event => {
    if (closing || !isAdmitted(event)) throw new Error('Paid-send request is unavailable')
    return event.senderFrame
  }
  const operate = (event, token, action) => {
    const frame = assertFrame(event)
    const authorization = admission.requireOwner(frame, token)
    const assertOwner = () => {
      if (assertFrame(event) !== frame || admission.requireOwner(frame, token) !== authorization) {
        throw new Error('Paid-send owner changed')
      }
    }
    const result = pending.then(async () => {
      assertOwner()
      if (!store) store = await openStore()
      assertOwner()
      const value = await action(store, authorization, assertOwner)
      assertOwner()
      return value
    })
    pending = result.then(() => undefined, () => undefined)
    return result
  }
  ipcMain.handle(channels.challenge, (event, request) =>
    admission.challenge(assertFrame(event), request),
  )
  ipcMain.handle(channels.authenticate, (event, proof) =>
    admission.authenticate(assertFrame(event), proof),
  )
  ipcMain.handle(channels.read, (event, token, key) =>
    operate(event, token, (state, { owner }) => {
      keySuffix(owner, key)
      return state.get(key)
    }),
  )
  ipcMain.handle(channels.write, (event, token, operations) =>
    operate(event, token, (state, authorization, assertOwner) =>
      writeRecords(state, authorization, operations, assertOwner),
    ),
  )
  ipcMain.handle(channels.walletInputs, (event, token) =>
    operate(event, token, async (state, { wallet }) => {
      const claims = await readWalletClaims(state, wallet)
      return [...new Set(claims.flatMap(claim => claim.outpoints))]
    }),
  )

  return {
    revoke(frame) { admission.revoke(frame) },
    close() {
      if (!closeAttempt) {
        closing = true
        closeAttempt = pending.then(() => store?.close())
      }
      return closeAttempt
    },
  }
}

module.exports = { channels, registerPaidSendIpc }
