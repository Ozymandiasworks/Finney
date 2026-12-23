const { crypto } = require('bitcore-lib-xec')

function isDigest(value) {
  return typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/.test(value)
}
function isHexBytes(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 16 * 1024 * 1024 &&
    value.length % 2 === 0 &&
    !/[^a-f0-9]/.test(value)
  )
}
const terminalPhases = new Set(['complete', 'canceled'])
const phases = new Set(['prepared', 'exported', 'submission-unknown', 'paid', 'delivered', 'canceling', ...terminalPhases])

function validReservedOutpoints(ids) {
  return Array.isArray(ids) && ids.length > 0 &&
    Array.from(ids).every(id => typeof id === 'string' && id === id.trim() &&
      /^[a-f0-9]{64}_(0|[1-9]\d{0,9})$/i.test(id) && Number(id.slice(65)) <= 0xffffffff) &&
    new Set(ids.map(id => id.toLowerCase())).size === ids.length
}

function matchesIds(actual, expected) {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    new Set(actual).size === expected.length &&
    expected.every(id => actual.includes(id))
  )
}

function validatePrepared(send) {
  if (
    !send ||
    typeof send !== 'object' ||
    !isHexBytes(send.envelope) ||
    typeof send.destination !== 'string' ||
    send.destination.length === 0 ||
    !Array.isArray(send.transactions) ||
    !Array.isArray(send.txids) ||
    send.transactions.length !== send.txids.length ||
    send.transactions.length === 0 ||
    !Array.from(send.transactions).every(isHexBytes) ||
    !Array.from(send.txids).every(isDigest) ||
    new Set(send.txids).size !== send.txids.length ||
    !send.history ||
    typeof send.history !== 'object' ||
    Array.isArray(send.history) ||
    !isDigest(send.history.index) ||
    (send.offlineFeeSats !== undefined &&
      (!Number.isSafeInteger(send.offlineFeeSats) || send.offlineFeeSats < 0 ||
        send.txids.length !== 1 || send.history.stampValue !== 546 ||
        send.reservationVersion !== 1)) ||
    (send.reservationVersion !== undefined &&
      (send.reservationVersion !== 1 || !validReservedOutpoints(send.history.spentOutpointIds)))
  ) {
    throw new Error('Invalid prepared paid send')
  }
}

function operationId(owner, envelope) {
  return crypto.Hash.sha256(Buffer.from(owner + envelope, 'hex')).toString('hex')
}

// One journal instance owns each protected owner namespace for the lifetime of
// its database. The owner digest must bind the wallet, network and relay.
class PaidSendJournal {
  constructor(privateState, owner) {
    if (!isDigest(owner)) {
      throw new Error('Invalid paid-send owner')
    }
    this.privateState = privateState
    this.owner = owner
    this.indexKey = 'paid-send/' + owner + '/pending'
    this.pending = Promise.resolve()
  }

  enqueue(work) {
    const result = this.pending.then(work)
    this.pending = result.then(() => undefined, () => undefined)
    return result
  }

  key(id) {
    if (!isDigest(id)) {
      throw new Error('Invalid paid-send operation')
    }
    return 'paid-send/' + this.owner + '/' + id
  }

  async read(id) {
    const record = await this.privateState.get(this.key(id))
    if (record === undefined) return undefined
    if (record?.owner !== this.owner || record.id !== id || !phases.has(record.phase)) {
      throw new Error('Invalid persisted paid send')
    }
    if (terminalPhases.has(record.phase)) {
      if (Object.keys(record).length !== 3) throw new Error('Invalid terminal paid send')
    } else {
      validatePrepared(record.send)
      if (operationId(this.owner, record.send.envelope) !== id) {
        throw new Error('Invalid persisted envelope identity')
      }
    }
    return record
  }

  async pendingIds() {
    const ids = await this.privateState.get(this.indexKey)
    if (ids === undefined) return []
    if (
      !Array.isArray(ids) ||
      !Array.from(ids).every(isDigest) ||
      new Set(ids).size !== ids.length
    ) {
      throw new Error('Invalid paid-send journal index')
    }
    return ids
  }

  pendingOutpointIds() {
    return this.enqueue(async () => {
      const outpoints = new Set()
      for (const id of await this.pendingIds()) {
        const record = await this.read(id)
        if (!record || terminalPhases.has(record.phase)) {
          throw new Error('Paid-send journal index is inconsistent')
        }
        if (record.phase === 'prepared' || record.phase === 'canceling') continue
        const ids = record.send.history.spentOutpointIds
        if (!validReservedOutpoints(ids)) {
          throw new Error('Unresolved paid-send inputs are unavailable')
        }
        for (const outpoint of ids) outpoints.add(outpoint)
      }
      return [...outpoints]
    })
  }

  async isCanceled(id) {
    return (await this.read(id))?.phase === 'canceled'
  }

  prepare(input) {
    return this.#prepare(input)
  }

  prepareAndRun(input, effects) {
    return this.#prepare(input, effects)
  }

  pendingExports(destination) {
    return this.enqueue(async () => {
      const exports = []
      for (const id of await this.pendingIds()) {
        const record = await this.read(id)
        if (record?.phase === 'exported' && record.send.destination === destination) {
          exports.push(record.send)
        }
      }
      return exports
    })
  }

  #prepare(input, effects) {
    const send = structuredClone(input)
    validatePrepared(send)
    const id = operationId(this.owner, send.envelope)
    return this.enqueue(async () => {
      effects?.assertOwner()
      const previous = await this.read(id)
      if (previous === undefined) {
        const pendingIds = await this.pendingIds()
        if (pendingIds.includes(id)) throw new Error('Paid-send journal record is missing')
        effects?.assertOwner()
        await this.privateState.batch([
          { type: 'put', key: this.key(id), value: { id, owner: this.owner, phase: send.offlineFeeSats === undefined ? 'prepared' : 'exported', send } },
          { type: 'put', key: this.indexKey, value: [...pendingIds, id] },
        ])
      } else if (!terminalPhases.has(previous.phase) &&
        previous.send.reservationVersion !== send.reservationVersion) {
        throw new Error('Paid-send reservation version changed')
      }
      // Startup recovery may observe this record as soon as the batch commits.
      // Keep the live sender's first run in the same queue slot as preparation.
      return effects ? this.#run(id, effects, true) : id
    })
  }

  run(id, effects, { allowSubmission = true } = {}) {
    return this.enqueue(() => this.#run(id, effects, allowSubmission))
  }

  async #run(id, effects, allowSubmission) {
    let record = await this.read(id)
    if (record === undefined) throw new Error('Paid-send journal record is missing')
    if (terminalPhases.has(record.phase)) return record.phase
    if (!(await this.pendingIds()).includes(id)) {
      throw new Error('Paid-send journal index is missing an active record')
    }

    const savePhase = async phase => {
      const updated = { ...record, phase }
      await this.privateState.put(this.key(id), updated)
      record = updated
    }
    const finish = async phase => {
      const pendingIds = await this.pendingIds()
      effects.assertOwner()
      await this.privateState.batch([
        { type: 'put', key: this.key(id), value: { id, owner: this.owner, phase } },
        { type: 'put', key: this.indexKey, value: pendingIds.filter(pending => pending !== id) },
      ])
      return phase
    }
    const send = record.send
    if (record.phase === 'exported') {
      effects.assertOwner()
      if (!(await effects.confirmExport?.(structuredClone(send)))) return 'exported'
      effects.assertOwner()
      await savePhase('delivered')
    } else if (record.phase === 'prepared') {
      if (allowSubmission) {
        effects.assertOwner()
        if (send.reservationVersion === 1 && !(await effects.reserveInputs?.(id))) {
          return 'prepared'
        }
        effects.assertOwner()
        // Record uncertainty before entering the payment transport.
        await savePhase('submission-unknown')
        effects.assertOwner()
        const ids = await effects.submit([...send.transactions])
        if (!matchesIds(ids, send.txids)) return 'submission-unknown'
        await savePhase('paid')
      } else {
        if (send.reservationVersion !== 1 || !effects.releaseUnsubmittedInputs) {
          return 'prepared'
        }
        effects.assertOwner()
        // Make the reservation impossible to submit before releasing it.
        await savePhase('canceling')
      }
    } else if (record.phase === 'submission-unknown') {
      effects.assertOwner()
      const ids = await effects.lookupAccepted([...send.txids])
      if (!matchesIds(ids, send.txids)) return 'submission-unknown'
      await savePhase('paid')
    }

    if (record.phase === 'canceling') {
      if (send.reservationVersion !== 1 || !effects.releaseUnsubmittedInputs) {
        throw new Error('Paid-send cancellation is unavailable')
      }
      effects.assertOwner()
      await effects.releaseUnsubmittedInputs(id, [...send.history.spentOutpointIds])
      effects.assertOwner()
      return finish('canceled')
    }

    if (record.phase === 'paid') {
      effects.assertOwner()
      await effects.deliver(send.destination, send.envelope)
      await savePhase('delivered')
    }

    effects.assertOwner()
    await effects.materializeHistory(structuredClone(send.history))
    effects.assertOwner()
    return finish('complete')
  }
}

module.exports = {
  PaidSendJournal,
  operationId,
  validatePrepared,
  isDigest,
  validReservedOutpoints,
}
