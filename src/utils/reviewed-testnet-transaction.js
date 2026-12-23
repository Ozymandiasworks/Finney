/* eslint-env node */
'use strict'

// Host tools load this verifier directly with CommonJS.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const assert = require('node:assert/strict')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Transaction, PublicKey, crypto } = require('bitcore-lib-xec')

function transaction(hex) {
  assert(
    typeof hex === 'string' &&
      hex.length <= 200000 &&
      /^(?:[0-9a-f]{2})+$/.test(hex),
    'Invalid transaction',
  )
  const tx = new Transaction(hex)
  assert(tx.toBuffer().toString('hex') === hex, 'Incomplete transaction')
  return tx
}

function verifySignedTransaction(expected, signedHex) {
  const signed = transaction(signedHex)
  assert(signed.inputs.length === expected.inputs.length, 'Wrong input count')
  signed.inputs.forEach((input, i) => {
    assert(
      input.script.isPublicKeyHashIn() && input.script.chunks.length === 2,
      'Missing signature',
    )
    const [sigBytes, keyBytes] = input.script.chunks.map(chunk => chunk.buf)
    const key = new PublicKey(keyBytes)
    const sig = crypto.Signature.fromTxFormat(sigBytes)
    const prev = expected.inputs[i].output
    assert(
      keyBytes.length === 33 &&
        sig.nhashtype === 0x41 &&
        crypto.Hash.sha256ripemd160(keyBytes).equals(
          prev.script.getPublicKeyHash(),
        ) &&
        signed.verifySignature(sig, key, i, prev.script, prev.satoshisBN),
      'Invalid payment signature',
    )
    expected.inputs[i].setScript(input.script)
  })
  assert(
    expected.toBuffer().equals(signed.toBuffer()),
    'Payment differs from reviewed transaction',
  )
  assert(
    expected.getFee() >= 2 * signed.toBuffer().length,
    'Fee below quoted rate',
  )
  return signed
}

module.exports = { transaction, verifySignedTransaction }
