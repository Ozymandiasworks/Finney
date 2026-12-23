import { defaultRelayUrl } from 'src/utils/constants'
import {
  isLocalDevelopmentUrl,
  LOCAL_DEVELOPMENT_TOKEN,
} from 'src/utils/local-development'
import { prepareTerminalComposerEvent } from './composer-request'
import './wallet-terminal.css'

// Display the admitted wallet state and hand off to the normal Chat composer.
export function mountWalletTerminal(app) {
  if (!isLocalDevelopmentUrl(defaultRelayUrl) || !LOCAL_DEVELOPMENT_TOKEN)
    return
  const globals = app.config.globalProperties
  const addressPattern = /^ectest:[a-z0-9]{42}$/
  const txidPattern = /^[a-f0-9]{64}$/
  const observationLifetime = 30000
  let active
  let expiryTimer
  let composing

  function element(tag, text, className) {
    const node = document.createElement(tag)
    if (text !== undefined) node.textContent = text
    if (className) node.className = className
    return node
  }

  function identity() {
    const address = globals.$wallet?.myAddress?.toCashAddress()
    if (!addressPattern.test(address)) return null
    const host = window.finneyReplyReview?.owner === address
    const guest = window.offlineReceiptOwner === address
    if (host === guest) return null
    return {
      address,
      role: guest ? 'offline' : 'host',
      binding: globals.$wallet.stampRestorationBinding,
    }
  }

  const sameIdentity = (left, right) =>
    !!left &&
    !!right &&
    left.address === right.address &&
    left.role === right.role &&
    left.binding === right.binding
  const walletState = () => globals.$pinia?.state?.value
  const satoshis = value => {
    const parsed =
      typeof value === 'number' || typeof value === 'bigint'
        ? Number(value)
        : NaN
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
  }
  const amount = value =>
    satoshis(value) === null
      ? 'Unavailable'
      : (Number(value) / 100).toFixed(2) + ' test XEC'
  const coinId = (txid, index) => txid + '_' + index

  async function pairedContact(address) {
    const endpoint =
      defaultRelayUrl + '/paired-contact/' + encodeURIComponent(address)
    const response = await fetch(endpoint, {
      headers: { Authorization: LOCAL_DEVELOPMENT_TOKEN },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) throw Error('Paired contact unavailable')
    const record = await response.json()
    if (
      record.format !== 'finney-public-contact-v1' ||
      !addressPattern.test(record.address) ||
      record.address === address
    )
      throw Error('Paired contact unavailable')
    return record.address
  }

  async function pairedReceipt(address, peer, txid) {
    if (!addressPattern.test(address) || !txidPattern.test(txid)) return null
    // The legacy receipt route matches the literal canonical address segment.
    const url = defaultRelayUrl + '/paired-payment/' + address + '/' + txid
    const response = await fetch(url, {
      headers: { Authorization: LOCAL_DEVELOPMENT_TOKEN },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) return null
    const receipt = await response.json()
    if (
      receipt.network !== 'ectest' ||
      receipt.sender !== address ||
      receipt.recipient !== peer ||
      receipt.txid !== txid ||
      !txidPattern.test(receipt.envelopeSha256) ||
      !Number.isSafeInteger(receipt.height) ||
      receipt.height <= 0
    )
      return null
    return { height: receipt.height, envelopeSha256: receipt.envelopeSha256 }
  }

  async function confirmedGuestExports(address, peer, history) {
    const journal = globals.$relayClient?.paidSendJournal?.(address, 'testnet')
    if (!journal?.pendingExports) return []
    const exports = await journal.pendingExports(peer)
    const known = new Set(history.map(row => row.id))
    const receipts = await Promise.all(
      exports.slice(-20).map(async entry => {
        try {
          const txid = entry.txids?.length === 1 && entry.txids[0]
          const saved = entry.history
          const items = saved?.message?.items
          if (
            !txidPattern.test(txid) ||
            entry.destination !== peer ||
            saved.senderAddress !== address ||
            !txidPattern.test(saved.index) ||
            known.has(saved.index) ||
            !Array.isArray(items) ||
            typeof entry.envelope !== 'string' ||
            !/^(?:[a-f0-9]{2}){1,20000}$/.test(entry.envelope)
          )
            return null
          const receipt = await pairedReceipt(address, peer, txid)
          if (!receipt) return null
          const bytes = Uint8Array.from(entry.envelope.match(/../g), octet =>
            parseInt(octet, 16),
          )
          const digest = new Uint8Array(
            await crypto.subtle.digest('SHA-256', bytes),
          )
          const envelopeSha256 = Array.from(digest, byte =>
            byte.toString(16).padStart(2, '0'),
          ).join('')
          if (receipt.envelopeSha256 !== envelopeSha256) return null
          return {
            id: saved.index,
            outbound: true,
            status: 'host-confirmed',
            hostHeight: receipt.height,
            receiptOnly: true,
            text: items
              .filter(
                item => item.type === 'text' && typeof item.text === 'string',
              )
              .map(item => item.text)
              .join('\n'),
            replyTo: items.find(item => item.type === 'reply')?.payloadDigest,
            stamp: { txid },
          }
        } catch {
          return null
        }
      }),
    )
    return receipts.filter(Boolean)
  }

  async function confirmSavedGuestReplies(address, peer, history) {
    const replies = history
      .filter(row => row.outbound && row.stamp && !row.hostHeight)
      .slice(-20)
    await Promise.all(
      replies.map(async row => {
        const receipt = await pairedReceipt(
          address,
          peer,
          row.stamp.txid,
        ).catch(() => null)
        if (receipt) row.hostHeight = receipt.height
      }),
    )
  }

  function publicHistory(address, peer) {
    const messages = walletState()?.chats?.chats?.[peer]?.messages
    if (!Array.isArray(messages)) return []
    return messages
      .slice(-100)
      .filter(
        row =>
          row.senderAddress === (row.outbound ? address : peer) &&
          Array.isArray(row.items),
      )
      .map(row => {
        const stamp = row.outpoints?.find(
          output => output.type === 'stamp' && txidPattern.test(output.txId),
        )
        return {
          id: row.payloadDigest,
          outbound: row.outbound === true,
          status: row.status,
          text: row.items
            .filter(
              item => item.type === 'text' && typeof item.text === 'string',
            )
            .map(item => item.text)
            .join('\n'),
          replyTo: row.items.find(item => item.type === 'reply')?.payloadDigest,
          stamp: stamp && {
            txid: stamp.txId,
            index: stamp.outputIndex,
            sats: stamp.satoshis,
          },
        }
      })
  }

  function publicOutput(output) {
    if (
      !addressPattern.test(output.address) ||
      !txidPattern.test(output.txId) ||
      !Number.isSafeInteger(output.outputIndex) ||
      satoshis(output.satoshis) === null
    )
      return null
    return {
      id: coinId(output.txId, output.outputIndex),
      address: output.address,
      sats: output.satoshis,
    }
  }

  function walletOutputs(wallet) {
    const map = wallet.storage?.getUtxoMap?.()
    if (!(map instanceof Map) || map.size > 256) return null
    const tracked = [...map.values()].map(publicOutput).filter(Boolean)
    // The existing planner applies the wallet's freeze and reservation rules.
    // Copy only public outpoint IDs. Its private input objects stay in the wallet.
    const inputs = wallet.spendableUtxos?.()
    if (!Array.isArray(inputs)) return null
    const eligible = new Set(
      inputs.map(input => coinId(input.txId, input.outputIndex)),
    )
    return Object.fromEntries(
      tracked.map(coin => [
        coin.id,
        { ...coin, eligible: eligible.has(coin.id) },
      ]),
    )
  }

  async function connectedObservation(owner, history) {
    const wallet = globals.$wallet
    const chain = wallet.chronikClient
    const tracked = walletOutputs(wallet)
    if (!chain || !tracked) return null
    const addresses = [
      ...new Set([owner, ...Object.values(tracked).map(coin => coin.address)]),
    ]
    if (addresses.length > 32) return null
    const first = await chain.blockchainInfo()
    if (
      !txidPattern.test(first?.tipHash) ||
      !Number.isSafeInteger(first.tipHeight)
    )
      return null
    const [outputs, confirmed] = await Promise.all([
      Promise.all(
        addresses.map(async address => [
          address,
          (await chain.address(address).utxos()).utxos,
        ]),
      ),
      Promise.all(
        history
          .filter(row => row.stamp)
          .slice(-25)
          .map(async ({ stamp }) => {
            try {
              const tx = await chain.tx(stamp.txid)
              if (
                tx.txid === stamp.txid &&
                tx.block?.height > 0 &&
                tx.block.height <= first.tipHeight &&
                satoshis(tx.outputs?.[stamp.index]?.sats) ===
                  satoshis(stamp.sats)
              )
                return [tx.txid, tx.block.height]
            } catch {
              /* Saved status remains visible if the current lookup fails. */
            }
            return null
          }),
      ),
    ])
    const last = await chain.blockchainInfo()
    if (
      last.tipHash !== first.tipHash ||
      last.tipHeight !== first.tipHeight ||
      JSON.stringify(walletOutputs(wallet)) !== JSON.stringify(tracked)
    )
      return null
    let primary = 0
    let other = 0
    let primarySyncPending = false
    const seen = new Set()
    for (const [address, rows] of outputs) {
      if (!Array.isArray(rows)) return null
      for (const row of rows) {
        if (
          row.blockHeight <= 0 ||
          row.blockHeight > first.tipHeight ||
          row.isCoinbase ||
          row.token ||
          Object.keys(row.plugins || {}).length
        )
          continue
        const key = coinId(row.outpoint.txid, row.outpoint.outIdx)
        if (seen.has(key)) return null
        seen.add(key)
        const coin = tracked[key]
        if (
          !coin ||
          coin.address !== address ||
          coin.sats !== satoshis(row.sats)
        ) {
          if (address === owner) primarySyncPending = true
          continue
        }
        if (address === owner) {
          if (coin.eligible) primary += coin.sats
        } else other += coin.sats
      }
    }
    return {
      primary: primarySyncPending ? null : primary,
      other,
      tip: last.tipHeight,
      checkedAt: new Date().toISOString(),
      confirmed: new Map(confirmed.filter(Boolean)),
    }
  }

  function savedObservation(address, peer) {
    const record = walletState()?.['paired-balance']?.observation
    if (
      record?.owner !== address ||
      record.peer !== peer ||
      !Number.isSafeInteger(record.tipHeight) ||
      typeof record.observedAt !== 'string'
    )
      return null
    const values = [record.receiving, record.change, record.stamps]
    if (
      !values.every(
        value => typeof value === 'string' && /^\d+\.\d{2}$/.test(value),
      )
    )
      return null
    return {
      primary: Math.round(Number(values[0]) * 100),
      other: Math.round((Number(values[1]) + Number(values[2])) * 100),
      tip: record.tipHeight,
      checkedAt: record.observedAt,
    }
  }

  const openButton = element(
    'button',
    'Open Finney Secure Terminal',
    'finney-legacy-open',
  )
  openButton.hidden = true
  const dialog = element('dialog', undefined, 'finney-legacy-terminal')
  const heading = element('h1', 'Finney Secure Terminal')
  heading.id = 'finney-legacy-title'
  dialog.setAttribute('aria-labelledby', heading.id)
  const back = element('button', 'Return to wallet')
  const refresh = element('button', 'Refresh balance')
  const compose = element('button', 'Compose', 'finney-terminal-compose')
  back.type = refresh.type = compose.type = 'button'
  refresh.hidden = compose.hidden = true
  const header = element('header')
  const actions = element('div', undefined, 'finney-legacy-actions')
  actions.append(back, refresh, compose)
  header.append(heading, actions)
  const status = element('p', '', 'finney-legacy-status')
  status.setAttribute('role', 'status')
  const notice = element('p', undefined, 'finney-legacy-notice')
  notice.hidden = true
  notice.setAttribute('role', 'alert')
  const walletHandoff = element(
    'div',
    undefined,
    'finney-terminal-wallet-handoff',
  )
  const walletInstruction = element('span')
  const returnToConversation = element(
    'button',
    'Return to terminal conversation',
  )
  returnToConversation.type = 'button'
  walletHandoff.append(walletInstruction, returnToConversation)
  const content = element('main')
  const summary = element('dl')
  summary.setAttribute('aria-label', 'Wallet balances')
  const conversation = element('section')
  conversation.setAttribute('aria-label', 'Paired conversation')
  dialog.append(header, status, notice, content)
  document.body.append(openButton, dialog)

  function field(group, label, value) {
    const row = element('div')
    row.append(element('dt', label), element('dd', value))
    group.append(row)
  }

  function renderBalance(current, phase, live) {
    const peer = current.peer
    summary.replaceChildren()
    field(summary, 'Receiving address', current.address)
    field(summary, 'Paired contact', peer)
    field(
      summary,
      'Primary spendable',
      live ? amount(live.primary) : 'Unavailable',
    )
    field(
      summary,
      'Verified other outputs',
      live ? amount(live.other) : 'Unavailable',
    )
    const observed = !live && savedObservation(current.address, peer)
    if (observed) {
      field(summary, 'Host-observed primary', amount(observed.primary))
      field(summary, 'Host-observed other outputs', amount(observed.other))
      field(
        summary,
        'Host observation',
        'Block ' + observed.tip.toLocaleString() + ' · ' + observed.checkedAt,
      )
    } else if (!live && satoshis(walletState()?.wallet?.balance) !== null) {
      field(summary, 'Saved wallet total', amount(walletState().wallet.balance))
    }
    if (live)
      field(
        summary,
        'Verified',
        'Block ' + live.tip.toLocaleString() + ' · ' + live.checkedAt,
      )
    else if (current.lastObservation) {
      const { tip, checkedAt } = current.lastObservation
      field(
        summary,
        'Last verified',
        'Block ' + tip.toLocaleString() + ' · ' + checkedAt,
      )
    }
    const states = {
      offline: 'Offline wallet',
      checking: 'Checking balances…',
      current: 'Connected wallet',
      expired: 'Balance observation expired. Refresh to check again.',
      unavailable: 'Balance check unavailable. Try refreshing again.',
    }
    status.textContent = states[phase]
    refresh.disabled = phase === 'checking'
  }

  function updateOfflineBalance(current) {
    const state = walletState()
    const observation = state?.['paired-balance']?.observation
    const saved = state?.wallet?.balance
    if (
      Object.hasOwn(current, 'balanceObservation') &&
      current.balanceObservation === observation &&
      current.savedBalance === saved
    )
      return
    current.balanceObservation = observation
    current.savedBalance = saved
    renderBalance(current, 'offline')
  }

  function renderConversation(current, history) {
    current.confirmationLabels = []
    const byId = new Map(history.map(row => [row.id, row]))
    const messages = []
    for (const row of history) {
      const bubble = element(
        'article',
        undefined,
        row.outbound ? 'outbound' : undefined,
      )
      bubble.append(element('strong', row.outbound ? 'You' : 'Paired contact'))
      if (row.replyTo)
        bubble.append(
          element(
            'blockquote',
            byId.has(row.replyTo)
              ? 'In reply to · ' + byId.get(row.replyTo).text
              : 'Original message unavailable',
          ),
        )
      bubble.append(element('p', row.text))
      const confirmation = element(
        'small',
        row.hostHeight
          ? 'Verified by paired host · block ' + row.hostHeight.toLocaleString()
          : row.status === 'host-confirmed'
          ? 'Verified by paired host'
          : 'Saved message · current confirmation unavailable',
      )
      bubble.append(confirmation)
      if (row.stamp) {
        current.confirmationLabels.push({
          txid: row.stamp.txid,
          label: confirmation,
        })
        const details = element('details')
        details.append(
          element('summary', 'Transaction details'),
          element('p', row.stamp.txid),
        )
        bubble.append(details)
      }
      if (row.receiptOnly && !row.outbound) {
        bubble.append(
          element(
            'p',
            'Reply unavailable. This message is missing from the wallet’s conversation.',
            'finney-legacy-receipt-limit',
          ),
        )
      } else if (
        !row.outbound &&
        ['confirmed', 'host-confirmed'].includes(row.status) &&
        txidPattern.test(row.id)
      ) {
        const reply = element('button', 'Reply', 'finney-legacy-reply')
        reply.type = 'button'
        reply.addEventListener('click', () => {
          void openComposer(current, row.id, reply)
        })
        bubble.append(reply)
      }
      messages.push(bubble)
    }
    if (!history.length) messages.push(element('p', 'No messages yet'))
    conversation.replaceChildren(...messages)
  }

  function currentRequest(current) {
    return (
      dialog.open && active === current && sameIdentity(identity(), current)
    )
  }

  function showNotice(text = '') {
    notice.textContent = text
    notice.hidden = !text
  }

  function selectedComposer(current) {
    if (
      !sameIdentity(identity(), current) ||
      globals.$router.currentRoute.value.params.address !== current.peer
    )
      return null
    return document.querySelector('footer.conversation-composer')
  }

  async function openComposer(current, digest, button) {
    if (
      !currentRequest(current) ||
      current.openingComposer ||
      document.querySelector('.finney-payment-review')
    )
      return
    current.openingComposer = true
    button.disabled = true
    showNotice()
    try {
      if (
        !(await samePair(current)) ||
        document.querySelector('.finney-payment-review')
      )
        return
      await globals.$router.push('/chat/' + current.peer)
      if (
        !currentRequest(current) ||
        !(await samePair(current)) ||
        document.querySelector('.finney-payment-review')
      )
        return
      const footer = selectedComposer(current)
      const request = {
        owner: current.address,
        peer: current.peer,
        role: current.role,
        binding: current.binding,
        digest,
        status: 'unavailable',
      }
      footer?.dispatchEvent(
        new CustomEvent(prepareTerminalComposerEvent, { detail: request }),
      )
      if (request.status !== 'prepared') {
        const unavailable = {
          draft:
            'A draft or payment review is already in progress. Return to the wallet to continue it.',
          missing:
            'Reply unavailable. The selected message is missing from the wallet’s conversation.',
        }
        showNotice(
          unavailable[request.status] ??
            'The wallet could not open the composer.',
        )
        return
      }
      composing = current
      walletInstruction.textContent = request.linkedDraft
        ? 'Your linked draft is open. Clear its quote to write a standalone message.'
        : current.role === 'offline'
        ? 'Use the composer menu and choose Review offline fee.'
        : 'Use Send message to review the fee.'
      footer.prepend(walletHandoff)
      openButton.hidden = true
      dialog.close()
      requestAnimationFrame(() => footer.querySelector('textarea')?.focus())
    } catch {
      if (currentRequest(current))
        showNotice('Could not open the paired wallet conversation. Try again.')
    } finally {
      current.openingComposer = false
      button.disabled = false
    }
  }

  async function samePair(current) {
    const peer = await pairedContact(current.address)
    if (!currentRequest(current)) return false
    if (peer === current.peer) return true
    dialog.close()
    return false
  }

  async function checkBalance(current, history = []) {
    if (
      !currentRequest(current) ||
      current.role !== 'host' ||
      !current.peer ||
      refresh.disabled
    )
      return
    window.clearTimeout(expiryTimer)
    renderBalance(current, 'checking')
    let deadline
    try {
      if (!(await samePair(current))) return
      const live = await Promise.race([
        connectedObservation(current.address, history),
        new Promise(resolve => {
          deadline = window.setTimeout(() => resolve(null), 6500)
        }),
      ])
      if (!currentRequest(current)) return
      if (!live) {
        renderBalance(current, 'unavailable')
        return
      }
      if (!(await samePair(current))) return
      current.lastObservation = { tip: live.tip, checkedAt: live.checkedAt }
      for (const { txid, label } of current.confirmationLabels) {
        const height = live.confirmed.get(txid)
        if (height)
          label.textContent = 'Confirmed · block ' + height.toLocaleString()
      }
      renderBalance(current, 'current', live)
      expiryTimer = window.setTimeout(() => {
        if (currentRequest(current)) renderBalance(current, 'expired')
      }, observationLifetime)
    } catch {
      if (currentRequest(current)) renderBalance(current, 'unavailable')
    } finally {
      window.clearTimeout(deadline)
    }
  }

  async function open() {
    const current = identity()
    if (
      !current ||
      dialog.open ||
      document.querySelector('.finney-payment-review')
    )
      return
    active = current
    showNotice()
    compose.hidden = true
    refresh.hidden = current.role !== 'host'
    refresh.disabled = true
    status.textContent = 'Opening paired wallet…'
    dialog.showModal()
    try {
      const peer = await pairedContact(current.address)
      if (!currentRequest(current)) return
      current.peer = peer
      const history = publicHistory(current.address, peer)
      content.replaceChildren(summary, conversation)
      renderConversation(current, history)
      compose.hidden = false
      if (current.role !== 'host') {
        updateOfflineBalance(current)
        const archived = await confirmedGuestExports(
          current.address,
          peer,
          history,
        ).catch(() => [])
        if (!currentRequest(current)) return
        const saved = publicHistory(current.address, peer)
        const known = new Set(saved.map(message => message.id))
        const messages = [
          ...saved,
          ...archived.filter(message => !known.has(message.id)),
        ]
        await confirmSavedGuestReplies(current.address, peer, messages)
        if (currentRequest(current) && (await samePair(current))) {
          renderConversation(current, messages)
          updateOfflineBalance(current)
        }
        return
      }
      refresh.disabled = false
      await checkBalance(current, history)
    } catch {
      if (!currentRequest(current)) return
      status.textContent = 'Paired wallet details unavailable'
      compose.hidden = true
      content.replaceChildren()
    }
  }

  back.addEventListener('click', () => dialog.close())
  refresh.addEventListener('click', () => {
    if (active) void checkBalance(active)
  })
  compose.addEventListener('click', () => {
    if (active?.peer) void openComposer(active, null, compose)
  })
  openButton.addEventListener('click', () => {
    void open()
  })
  returnToConversation.addEventListener('click', () => {
    if (composing && selectedComposer(composing)) void open()
  })
  dialog.addEventListener('close', () => {
    window.clearTimeout(expiryTimer)
    active = null
    content.replaceChildren()
    summary.replaceChildren()
    conversation.replaceChildren()
  })
  const identityTimer = window.setInterval(() => {
    const current = identity()
    if (
      composing &&
      selectedComposer(composing) !== walletHandoff.parentElement
    ) {
      composing = undefined
      walletHandoff.remove()
    }
    openButton.hidden = !current || !!composing
    if (!dialog.open) return
    if (!sameIdentity(active, current)) dialog.close()
    else if (active.role === 'offline' && active.peer && summary.isConnected)
      updateOfflineBalance(active)
  }, 500)

  return () => {
    window.clearInterval(identityTimer)
    window.clearTimeout(expiryTimer)
    active = undefined
    composing = undefined
    dialog.close()
    dialog.remove()
    openButton.remove()
    walletHandoff.remove()
  }
}
