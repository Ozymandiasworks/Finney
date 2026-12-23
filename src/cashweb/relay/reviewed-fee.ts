import assert from 'assert'
import type { Transaction } from 'bitcore-lib-xec'
import type { ChronikClient } from 'chronik-client'
import { calcUtxoId, selectLiveReceivedOutpoint } from '../wallet/helpers'

// The review can open offline. Check the actual inputs against the indexer
// after approval, before handing the reviewed payment to the send journal.
export async function checkReviewedFee(
  client: ChronikClient,
  transactions: Transaction[],
  network: string,
  reviewedFee: number,
  assertOwner: () => void,
) {
  const pages = new Map<string, unknown>()
  const inputs = new Set<string>()
  let fee = BigInt(0)
  for (const transaction of transactions) {
    for (const input of transaction.inputs) {
      const previous = input.output
      assert(previous, 'Missing reviewed input value')
      const address = previous.script.toAddress(network).toCashAddress()
      const output = {
        txId: input.prevTxId.toString('hex'),
        outputIndex: input.outputIndex,
        satoshis: previous.satoshis,
      }
      const id = calcUtxoId(output)
      assert(!inputs.has(id), 'Repeated reviewed payment input')
      inputs.add(id)
      if (!pages.has(address)) {
        assertOwner()
        pages.set(address, await client.address(address).utxos())
        assertOwner()
      }
      assert(
        selectLiveReceivedOutpoint(
          pages.get(address),
          previous.script.toHex(),
          output,
        ),
        'The reviewed input amount or availability has changed',
      )
      fee += BigInt(previous.satoshis)
    }
    for (const output of transaction.outputs) {
      assert(Number.isSafeInteger(output.satoshis) && output.satoshis >= 0)
      fee -= BigInt(output.satoshis)
    }
  }
  assert(fee === BigInt(reviewedFee), 'The reviewed miner fee has changed')
}
