'use strict'

const assert = require('node:assert/strict')
const path = require('node:path')
const { loadCandidate, readBounded, readOfflineReview, reviewTransferFee, confirmTransfer, readConfirmedEnvelope, publishTransfer } = require('./paid-message-transfer')
const { submitReviewed } = require('./paid-submission.cjs')

// Only the separate fee-review action creates this candidate. Settlement
// requires the same wallet review code and the exact fee the user saw.
async function settleReply(action, { directory, inbox, expected, approvedFeeSats, text }, chain, relay, seen, readPairInputs) {
  assert(action === 'submit' || action === 'confirm')
  assert.equal(Boolean(inbox), action === 'confirm', 'Only confirmation can publish to an inbox')
  assert(Number.isSafeInteger(approvedFeeSats) && approvedFeeSats >= 0)
  const { bytes, envelope, feeSats, paired } = readOfflineReview(expected, text)
  assert.equal(feeSats, approvedFeeSats, 'Fee differs from the approved reply')
  const saved = await loadCandidate(directory, expected.txid)
  assert(saved.equals(envelope), 'Message differs from the saved wallet review')
  const quoteFile = path.join(directory, expected.txid + '.finney-fee-review.json')
  const savedQuote = JSON.parse(await readBounded(quoteFile, 2048))
  assert.equal(savedQuote.feeSats, approvedFeeSats, 'Fee differs from the host review')
  assert.equal(savedQuote.txid, expected.txid)
  assert.equal(savedQuote.sender, expected.sender)
  assert.equal(savedQuote.recipient, expected.recipient)
  assert.equal(savedQuote.stampSats, 546)
  if (action === 'confirm') {
    const transfer = await confirmTransfer(chain, expected, envelope)
    await relay.validateMessages(expected.recipient, readConfirmedEnvelope(expected, envelope, transfer.receipt))
    await publishTransfer(inbox, transfer)
    return transfer.receipt
  }
  return submitReviewed(expected.txid, bytes.toString('hex'), {
    seen,
    async checkInputs() {
      const quote = await reviewTransferFee(chain, relay, expected, envelope, expected.sender, paired ? readPairInputs : undefined)
      assert.equal(quote.feeSats, approvedFeeSats, 'Current fee differs from the approved reply')
    },
    broadcast: raw => chain.broadcastTx(raw),
  })
}

module.exports = { settleReply }
