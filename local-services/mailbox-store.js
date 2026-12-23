'use strict'

const path = require('path')
const { Message } = require('../src/cashweb/relay/relay_pb')

// A successful delivery response must mean that both the envelope and its
// payload can be fetched after a restart. LevelDB publishes the batch together.
function mailboxStore(directory) {
  const boxes = new Map()
  const payloads = new Map()
  const profiles = new Map()
  const registryKeys = new Map()
  const receivedTransfers = new Map()
  const db = directory && require('level')(path.resolve(directory), { valueEncoding: 'binary' })
  let pending = Promise.resolve()

  function box(address) {
    if (!boxes.has(address)) boxes.set(address, new Map())
    return boxes.get(address)
  }
  function serialize(operation) {
    const result = pending.then(operation)
    pending = result.catch(() => {})
    return result
  }
  const key = (address, digest) => JSON.stringify([address, digest])
  function directoryRecords(type, records) {
    return {
      get size() { return records.size },
      get(address) { return records.get(address) },
      set(address, raw) {
        return serialize(async () => {
          if (db) await db.put(JSON.stringify([type, address]), raw, { sync: true })
          records.set(address, raw)
        })
      },
    }
  }
  return {
    profiles: directoryRecords('profile', profiles),
    registryKeys: directoryRecords('registry', registryKeys),
    get size() { return boxes.size },
    async open() {
      if (!db) return
      await db.open()
      for await (const {key: storedKey, value} of db.createReadStream()) {
        const [type, address, digest] = JSON.parse(storedKey)
        if (type === 'message') box(address).set(digest, Message.deserializeBinary(value))
        else if (type === 'payload') payloads.set(key(address,digest), Buffer.from(value))
        else if (type === 'profile') profiles.set(address, Buffer.from(value))
        else if (type === 'registry') registryKeys.set(address, Buffer.from(value))
        else if (type === 'paired-transfer') receivedTransfers.set(key(address, digest),
          value.length === 1 && value[0] === 1 ? null : JSON.parse(value.toString('utf8')))
        else throw Error('Unexpected relay storage record')
      }
    },
    messages(address) {
      return Array.from(boxes.get(address)?.values() || [])
        .sort((left,right) => left.getReceivedTime() - right.getReceivedTime())
    },
    payload(address,digest) { return payloads.get(key(address,digest)) },
    hasTransferReceipt(address, txid) { return !!receivedTransfers.get(key(address, txid)) },
    transferReceipt(address, txid) {
      const receipt = receivedTransfers.get(key(address, txid))
      return receipt && boxes.get(address)?.has(receipt.payloadDigest) ? receipt : null
    },
    add(address, validated, receipt) {
      return serialize(async () => {
        const transferKey = receipt && key(address, receipt.txid)
        if (transferKey && receivedTransfers.get(transferKey)) return []
        // Upgrade old one-byte import markers without restoring deleted messages.
        const alreadyImported = transferKey && receivedTransfers.has(transferKey)
        const current = boxes.get(address)
        const added = new Map()
        const bodies = new Map()
        const writes = []
        let last = 0
        if (current) for (const message of current.values()) last = Math.max(last,message.getReceivedTime())
        for (const {message,digest} of alreadyImported ? [] : validated) {
          const body = Buffer.from(message.getPayload_asU8())
          if (digest && body.length && !payloads.has(key(address,digest)) && !bodies.has(digest)) {
            writes.push({type:'put',key:JSON.stringify(['payload',address,digest]),value:body})
            bodies.set(digest,body)
          }
          if (current?.has(digest) || added.has(digest)) continue
          last = Math.max(Date.now(), last + 1)
          message.setReceivedTime(last)
          writes.push({type:'put',key:JSON.stringify(['message',address,digest]),value:Buffer.from(message.serializeBinary())})
          added.set(digest,message)
        }
        // Keep the import marker after a user deletes their message. Publish it
        // atomically with the inbox entry so an interrupted import can retry.
        if (transferKey) writes.push({type:'put',key:JSON.stringify(['paired-transfer',address,receipt.txid]),value:Buffer.from(JSON.stringify(receipt))})
        if (db && writes.length) await db.batch(writes,{sync:true})
        if (transferKey) receivedTransfers.set(transferKey, receipt)
        for (const [digest,message] of added) box(address).set(digest,message)
        for (const [digest,body] of bodies) payloads.set(key(address,digest),body)
        return Array.from(added.values())
      })
    },
    remove(address,digest) {
      return serialize(async () => {
        if (db) await db.batch(['message','payload'].map(type=>({type:'del',key:JSON.stringify([type,address,digest])})),{sync:true})
        boxes.get(address)?.delete(digest)
        payloads.delete(key(address,digest))
      })
    },
    async close() { await pending; if (db) await db.close() },
  }
}
module.exports = mailboxStore
