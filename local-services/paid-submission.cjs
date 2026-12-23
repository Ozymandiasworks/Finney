'use strict'

async function transactionSeen(client, origin, id, hex, request = fetch) {
  const result = await request(origin + '/tx/' + id, { signal: AbortSignal.timeout(15000), redirect: 'error' })
  await result.body?.cancel()
  if (result.status === 404) return false
  if (result.status !== 200 || (await client.rawTx(id)).rawTx !== hex) throw Error('Could not reconcile the transaction')
  return true
}

// The signed bytes and ID stay fixed across retries. A lost RPC response
// can mean that the server accepted the transaction.
class SubmissionUnknown extends Error {}

async function submitReviewed(id, hex, { seen, checkInputs, broadcast }) {
  if (await seen(id, hex)) return {txid:id, alreadySubmitted:true}
  let attempted = false
  try {
    await checkInputs()
    attempted = true
    const result = await broadcast(hex)
    if (result.txid !== id) throw Error('Unexpected transaction ID returned by Chronik')
    return {txid:id}
  } catch (error) {
    try {
      if (await seen(id, hex)) return {txid:id, reconciled:true}
    } catch (lookupError) {
      if (!attempted) throw lookupError
      throw new SubmissionUnknown('Payment submission could not be verified', { cause: lookupError })
    }
    if (attempted) throw new SubmissionUnknown('Payment submission could not be verified', { cause: error })
    throw error
  }
}

async function confirmedHeight(client, id, hex) {
  const tx = await client.tx(id)
  if (tx.txid !== id || !Number.isSafeInteger(tx.block?.height) || tx.block.height < 1) {
    throw Error('Payment awaiting confirmation')
  }
  if ((await client.rawTx(id)).rawTx !== hex) throw Error('Confirmed payment bytes differ')
  return tx.block.height
}
module.exports = { transactionSeen, submitReviewed, confirmedHeight, SubmissionUnknown }
