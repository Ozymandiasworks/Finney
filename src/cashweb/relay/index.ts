import axios from 'axios'
import {
  Payload,
  Message,
  MessagePage,
  MessageSet,
  Profile,
  PayloadEntry,
} from './relay_pb'
import p2pkh from './p2pkh_pb'

import { SignedPayload } from '../signed_payload/payload_pb'
import pop, { legacyPaymentDisabledMessage } from '../pop'
// TODO: Relay code should not depend on Stamp base code. Fix this import
import VCard from 'vcf'
import EventEmitter from 'events'
import { MessageConstructor } from './constructors'
import { arrayBufferToBase64 } from './images'

import { PayloadConstructor } from './crypto'
import { messageMixin, type ParsedMessage } from './extension'
import { calcUtxoId, selectLiveStampOutpoint } from '../wallet/helpers'
import assert from 'assert'
import { Payment } from '../bip70/paymentrequest_pb'

import WebSocket from 'isomorphic-ws'
import {
  PublicKey,
  crypto,
  Transaction,
  Networks,
  Address,
  PrivateKey,
  Script,
} from 'bitcore-lib-xec'
import { isRelayServerTime, MessageStore } from './storage/storage'
import { Wallet } from '../wallet'
import { Utxo } from '../types/utxo'
import { defaultAcceptancePrice } from 'src/utils/constants'
import { pAll } from './pAll'
import type {
  ReceivedMessage,
  ReceivedMessageWrapper,
  UIOutput,
  UIStampOutput,
} from '../types/user-interface'
import type {
  MessageItem,
  MessageWrapper,
  P2PKHSendItem,
  ReceivedStampPosition,
  ReplyItem,
  TextItem,
} from '../types/messages'
import { encodeEntry } from './encode-entry'
import { decodeEntry } from './decode-entry'
import { verifyProfileMetadata } from './profile-validation'

type HttpResponseLike = {
  status?: number
  data?: unknown
}

type ReceiptWalletEffects = {
  incoming: readonly { utxo: Utxo; confirmed: boolean }[]
  spentUtxoIds: readonly string[]
}

type ReceiptContext = {
  wallet: RelayClient['wallet']
  storage: Wallet['storage'] | undefined
  identityPrivateKey: Wallet['identityPrivKey']
  messageStore: MessageStore
  payloadConstructor: PayloadConstructor
  networkName: string
  displayNetwork: string
  isCurrent: () => boolean
}

type RelaySocketSession = {
  mailbox: string
  isCurrent: () => boolean
  replaceSocket: (socket: WebSocket) => void
  stop: () => void
}

type ReceivingMessage = {
  isCurrent: ReceiptContext['isCurrent']
  result: Promise<ReceivedMessageWrapper | null>
}

type StampRestorationInputs = {
  wallet: Wallet
  identityPrivateKey: Wallet['identityPrivKey']
  chronikClient: Wallet['chronikClient']
}

type PreparedReceipt = {
  finalizedMessage: ReceivedMessageWrapper
  receivedStampPositions: ReceivedStampPosition[]
}

type ReceivedStampGroup = { transactionOrdinal: number; outputs: Utxo[] }

function isStampOrdinal(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 0x7fffffff
  )
}

function groupAnnotatedStamps(
  persistedStamps: Utxo[],
  annotation: unknown,
): ReceivedStampGroup[] | null {
  if (!Array.isArray(annotation) || annotation.length !== persistedStamps.length) {
    return null
  }

  const remaining = new Map<string, Utxo>()
  for (const stamp of persistedStamps) {
    if (
      typeof stamp.txId !== 'string' ||
      !/^[0-9a-f]{64}$/.test(stamp.txId) ||
      !Number.isInteger(stamp.outputIndex) ||
      stamp.outputIndex < 0 ||
      stamp.outputIndex > 0xffffffff
    ) {
      return null
    }
    remaining.set(calcUtxoId(stamp), stamp)
  }
  if (remaining.size !== persistedStamps.length) {
    return null
  }

  const byOrdinal = new Map<number, { txId: string; outputs: Map<number, Utxo> }>()
  for (const row of annotation) {
    if (typeof row !== 'object' || row === null || Object.keys(row).length !== 3) {
      return null
    }
    const { outpointId, transactionOrdinal, voutOrdinal } =
      row as Partial<ReceivedStampPosition>
    if (
      typeof outpointId !== 'string' ||
      !isStampOrdinal(transactionOrdinal) ||
      !isStampOrdinal(voutOrdinal)
    ) {
      return null
    }
    const stamp = remaining.get(outpointId)
    if (!stamp) {
      return null
    }
    remaining.delete(outpointId)

    let group = byOrdinal.get(transactionOrdinal)
    if (!group) {
      group = { txId: stamp.txId, outputs: new Map() }
      byOrdinal.set(transactionOrdinal, group)
    }
    if (group.txId !== stamp.txId || group.outputs.has(voutOrdinal)) {
      return null
    }
    group.outputs.set(voutOrdinal, stamp)
  }

  const groups: ReceivedStampGroup[] = []
  for (const [transactionOrdinal, group] of byOrdinal) {
    const outputs: Utxo[] = []
    for (let voutOrdinal = 0; voutOrdinal < group.outputs.size; voutOrdinal++) {
      const stamp = group.outputs.get(voutOrdinal)
      if (!stamp) {
        return null
      }
      outputs.push(stamp)
    }
    groups.push({ transactionOrdinal, outputs })
  }
  return groups.sort((a, b) => a.transactionOrdinal - b.transactionOrdinal)
}

class StaleRelayRefreshError extends Error {
  constructor() {
    super('Relay refresh context changed')
    this.name = 'StaleRelayRefreshError'
  }
}

class StaleStampProofResultError extends Error {
  constructor(readonly acceptedTxid: string) {
    super('Stamp redemption was accepted. Its proof context is no longer current.')
    this.name = 'StaleStampProofResultError'
  }
}

function getErrorResponse(err: unknown): HttpResponseLike | undefined {
  if (typeof err !== 'object' || err === null || !('response' in err)) {
    return undefined
  }
  const response = (err as { response?: unknown }).response
  if (typeof response !== 'object' || response === null) {
    return undefined
  }
  return response as HttpResponseLike
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export class ReadOnlyRelayClient {
  url: string
  networkName: string
  displayNetwork: string
  networkPrefix: string

  constructor(url: string, networkName: string, displayNetwork: string) {
    this.url = url
    this.networkName = networkName
    this.networkPrefix = Networks.get(networkName).prefix
    this.displayNetwork = displayNetwork
  }

  toAPIAddress(address: string | Address): string {
    return new Address(
      new Address(address).hashBuffer,
      Networks.get(this.networkName, undefined),
    ).toCashAddress()
  }

  toXAddress(address: string | Address): string {
    return new Address(
      new Address(address).hashBuffer,
      Networks.get(this.displayNetwork, undefined),
    ).toCashAddress()
  }

  async getRelayData(address: string | Address) {
    const addressLegacy = this.toAPIAddress(address)

    const url = `${this.url}/profiles/${addressLegacy}`
    const response = await axios({
      method: 'get',
      url,
      responseType: 'arraybuffer',
    })
    const metadata = SignedPayload.deserializeBinary(response.data)

    const { rawPayload } = verifyProfileMetadata(
      metadata,
      addressLegacy,
      this.networkName,
    )
    const pubKey = metadata.getPublicKey()
    assert(typeof pubKey !== 'string', 'invalid profile public key')

    const payload = Profile.deserializeBinary(rawPayload)

    // Find vCard
    function isVCard(entry: PayloadEntry) {
      return entry.getKind() === 'vcard'
    }
    const entryList = payload.getEntriesList()
    const rawCard = entryList.find(isVCard)?.getBody() // TODO: Cancel if not found
    assert(typeof rawCard !== 'string')
    let name = 'Undefined'
    try {
      const strCard = new TextDecoder().decode(rawCard)
      const vCard = new VCard().parse(strCard)
      name = vCard.data.fn.valueOf().toString()
    } catch (err) {
      console.error('Error parsing vcard', err)
    }
    // const bio = vCard.data.note._data
    const bio = ''

    // Get avatar
    function isAvatar(entry: PayloadEntry) {
      return entry.getKind() === 'avatar'
    }
    const avatarEntry = entryList.find(isAvatar)
    const rawAvatar = avatarEntry?.getBody()

    const value = avatarEntry?.getHeadersList()[0].getValue()
    assert(rawAvatar && typeof rawAvatar !== 'string')
    const avatarDataURL =
      'data:' + value + ';base64,' + arrayBufferToBase64(rawAvatar)

    const profile = {
      name,
      bio,
      avatar: avatarDataURL,
      pubKey,
    }
    const inbox = {
      acceptancePrice: defaultAcceptancePrice, // TODO: Parse from profile
    }
    const relayData = {
      profile,
      inbox,
      notify: true,
    }
    return relayData
  }
}

export class RelayClient extends ReadOnlyRelayClient {
  url: string
  events: EventEmitter
  wallet?: Wallet
  getPubKey: (address: string) => PublicKey | null
  messageStore: MessageStore
  relayReconnectInterval: number
  payloadConstructor: PayloadConstructor
  messageConstructor: MessageConstructor
  token?: string
  private stampRestorationWalletBinding = Symbol()
  private stampProofAuthBinding = Symbol()
  private readonly receivingMessages = new Map<string, ReceivingMessage>()
  private relaySocketSession?: RelaySocketSession

  constructor(
    url: string,
    wallet: Wallet,
    {
      networkName = 'testnet',
      relayReconnectInterval = 10_000,
      getPubKey,
      messageStore,
    }: {
      relayReconnectInterval?: number
      networkName?: string
      messageStore: MessageStore
      getPubKey: (address: string) => PublicKey | null
    },
  ) {
    super(url, networkName, networkName)
    assert(networkName, 'Missing networkName while initializing RelayClient')
    assert(url, 'Missing url while initializing RelayClient')
    assert(getPubKey, 'Missing getPubKey while initializing RelayClient')
    assert(messageStore, 'Missing messageStore while initializing RelayClient')

    this.url = url
    this.events = new EventEmitter()
    this.wallet = wallet
    this.getPubKey = getPubKey
    this.messageStore = messageStore
    this.relayReconnectInterval = relayReconnectInterval
    this.payloadConstructor = new PayloadConstructor({ networkName })
    this.messageConstructor = new MessageConstructor({ networkName })
    this.token = undefined
  }

  setToken(token: string) {
    if (this.token === token) return
    this.stampProofAuthBinding = Symbol()
    this.token = token
    this.closeWebsocket()
  }

  setWallet(wallet: Wallet) {
    if (this.wallet === wallet) return
    this.stampRestorationWalletBinding = Symbol()
    this.wallet = wallet
    this.closeWebsocket()
  }

  /**
   * Deterministically reconstruct the private keys for the stamp outputs on a
   * persisted received message. The stored message intentionally omits private
   * keys, so callers must derive them again from the payload digest and the
   * recipient identity key.
   */
  private deriveReceivedStampKeys(
    digest: string,
    persistedStamps: Utxo[],
    inputs?: StampRestorationInputs,
    storedMessage?: Pick<MessageWrapper, 'receivedStampPositions'>,
  ) {
    const wallet = inputs ? inputs.wallet : this.wallet
    assert(wallet, 'Wallet not available while deriving received stamps')
    const identityPrivateKey = inputs
      ? inputs.identityPrivateKey
      : wallet.identityPrivKey
    assert(identityPrivateKey, 'No identity privkey set while deriving stamps')
    assert(/^[0-9a-fA-F]{64}$/.test(digest), 'Invalid payload digest')

    const annotated =
      storedMessage !== undefined &&
      Object.prototype.hasOwnProperty.call(storedMessage, 'receivedStampPositions')
    let groups: ReceivedStampGroup[]
    if (annotated) {
      const verified = groupAnnotatedStamps(
        persistedStamps,
        storedMessage?.receivedStampPositions,
      )
      if (!verified) {
        console.error('Invalid persisted stamp positions; refusing to restore')
        return []
      }
      groups = verified
    } else {
      const legacyGroups: Array<{ txId: string; outputs: Utxo[] }> = []
      for (const persistedStamp of persistedStamps) {
        let group = legacyGroups.find(item => item.txId === persistedStamp.txId)
        if (!group) {
          group = { txId: persistedStamp.txId, outputs: [] }
          legacyGroups.push(group)
        }
        group.outputs.push(persistedStamp)
      }
      groups = legacyGroups.map(({ outputs }, transactionOrdinal) => ({
        transactionOrdinal,
        outputs,
      }))
    }

    const payloadDigest = Buffer.from(digest, 'hex')
    const stampRootHDPrivKey = this.payloadConstructor
      .constructStampHDPrivateKey(payloadDigest, identityPrivateKey)
      .deriveChild(44)
      .deriveChild(145)

    const derived: Array<{
      persistedStamp: Utxo
      privKey: PrivateKey
      address: string
    }> = []

    for (const { transactionOrdinal, outputs } of groups) {
      const stampTxHDPrivKey = stampRootHDPrivKey.deriveChild(transactionOrdinal)
      for (const [j, persistedStamp] of outputs.entries()) {
        const outputPrivKey = stampTxHDPrivKey.deriveChild(j).privateKey
        const computedAddress = new PublicKey(
          crypto.Point.pointToCompressed(outputPrivKey.toPublicKey().point),
        )
          .toAddress(this.networkName)
          .toCashAddress()

        if (persistedStamp.address !== computedAddress) {
          console.error(
            'Persisted stamp address does not match re-derived key; refusing to restore',
            calcUtxoId(persistedStamp),
          )
          if (annotated) {
            return []
          }
          continue
        }

        derived.push({
          persistedStamp,
          privKey: Object.freeze(outputPrivKey),
          address: computedAddress,
        })
      }
    }

    return derived
  }

  /**
   * Resolve a persisted stamp to the canonical live XEC outpoint reported by
   * Chronik. Historical Stamp/early-Finney records may contain a Lotus-style
   * transaction ID, so the persisted txid cannot be trusted as the primary
   * lookup key. The deterministic stamp address + amount is authoritative.
   */
  private async resolveLiveReceivedStamp(
    persistedStamp: Utxo,
    privKey: PrivateKey,
    inputs?: StampRestorationInputs,
  ): Promise<Utxo | null> {
    const wallet = inputs ? inputs.wallet : this.wallet
    assert(wallet, 'Wallet not available while resolving received stamps')
    const chronikClient = inputs ? inputs.chronikClient : wallet.chronikClient
    assert(chronikClient, 'Chronik is unavailable while resolving stamps')

    const stamp = { ...persistedStamp }
    const expectedScript = Script.buildPublicKeyHashOut(stamp.address).toHex()
    const response = await chronikClient.address(stamp.address).utxos()
    const outpoint = selectLiveStampOutpoint(response, expectedScript, stamp)
    return outpoint ? { ...stamp, ...outpoint, privKey } : null
  }

  private async validateReceivedOutput(
    output: Utxo,
  ): Promise<{ utxo: Utxo; confirmed: boolean } | null> {
    const wallet = this.wallet
    assert(wallet, 'Wallet not available while validating received outputs')
    const chronikClient = wallet.chronikClient
    assert(chronikClient, 'Chronik is unavailable while validating outputs')

    const response = await chronikClient.address(output.address).utxos()
    const outputId = calcUtxoId(output)
    const live = response.utxos.find(
      utxo =>
        `${utxo.outpoint.txid}_${utxo.outpoint.outIdx}` === outputId &&
        Number(utxo.sats) === output.satoshis,
    )
    if (!live) {
      return null
    }

    return {
      utxo: {
        ...output,
        txId: live.outpoint.txid,
        outputIndex: live.outpoint.outIdx,
        satoshis: Number(live.sats),
      },
      confirmed: live.blockHeight >= 0,
    }
  }

  /**
   * Reconstruct recipient-spendable stamp keys from persisted received
   * messages and resolve each one against Chronik before inserting it into the
   * live wallet. This prevents stale Lotus-style outpoint IDs from polluting
   * wallet state after restart.
   */
  async rehydrateReceivedStampUtxos(targetDigest?: string) {
    const wallet = this.wallet
    assert(wallet, 'Wallet not available while restoring received stamps')
    const storage = wallet.storage
    const messageStore = this.messageStore
    const walletBinding = this.stampRestorationWalletBinding
    const restorationBinding = wallet.stampRestorationBinding
    const inputs: StampRestorationInputs = {
      wallet,
      identityPrivateKey: wallet.identityPrivKey,
      chronikClient: wallet.chronikClient,
    }
    const hasCurrentMessageStore = () => this.messageStore === messageStore
    const hasCurrentIdentity = () =>
      hasCurrentMessageStore() &&
      this.wallet === wallet &&
      this.stampRestorationWalletBinding === walletBinding &&
      wallet.storage === storage &&
      wallet.stampRestorationBinding === restorationBinding &&
      wallet.identityPrivKey === inputs.identityPrivateKey
    const hasCurrentClient = () =>
      hasCurrentIdentity() && wallet.chronikClient === inputs.chronikClient

    const frozenIds = new Set<string>()
    const frozenIterator = await storage.frozenUtxosIter()
    if (!hasCurrentMessageStore()) {
      await frozenIterator.return?.()
      return 0
    }
    for await (const outpoint of frozenIterator) {
      if (!hasCurrentMessageStore()) {
        return 0
      }
      frozenIds.add(calcUtxoId(outpoint))
    }

    if (!hasCurrentMessageStore()) {
      return 0
    }
    const messageIterator = await messageStore.getIterator()
    if (!hasCurrentMessageStore()) {
      await messageIterator.return?.()
      return 0
    }
    let restored = 0

    restoreMessages: for await (const messageWrapper of messageIterator) {
      if (!hasCurrentMessageStore()) {
        break
      }
      if (!messageWrapper?.message || messageWrapper.message.outbound) {
        continue
      }
      if (targetDigest && messageWrapper.index !== targetDigest) {
        continue
      }
      if (!/^[0-9a-fA-F]{64}$/.test(messageWrapper.index)) {
        continue
      }

      const persistedStamps = messageWrapper.message.outpoints.filter(
        outpoint => outpoint.type === 'stamp',
      )
      if (persistedStamps.length === 0) {
        continue
      }

      if (!hasCurrentIdentity()) {
        break
      }
      const derived = this.deriveReceivedStampKeys(
        messageWrapper.index,
        persistedStamps,
        inputs,
        messageWrapper,
      )
      for (const item of derived) {
        if (!hasCurrentClient()) {
          break restoreMessages
        }
        try {
          const live = await this.resolveLiveReceivedStamp(
            item.persistedStamp,
            item.privKey,
            inputs,
          )
          if (!hasCurrentClient()) {
            break restoreMessages
          }
          if (!live) {
            console.log(
              'Received stamp is no longer unspent',
              calcUtxoId(item.persistedStamp),
            )
            continue
          }

          const persistedId = calcUtxoId(item.persistedStamp)
          const liveId = calcUtxoId(live)
          if (persistedId !== liveId) {
            console.log(
              'Resolved legacy received stamp to canonical XEC outpoint',
              persistedId,
              '=>',
              liveId,
            )
          }

          if (
            frozenIds.has(liveId) ||
            storage.getById(liveId) !== undefined
          ) {
            continue
          }
          if (!hasCurrentClient()) {
            break restoreMessages
          }
          wallet.putUtxo(live)
          restored += 1
        } catch {
          if (!hasCurrentClient()) {
            break restoreMessages
          }
          console.error('Unable to rehydrate received stamp')
        }
      }
      // The final outpoint may have failed or skipped while the store changed.
      if (!hasCurrentMessageStore()) {
        break
      }
    }

    if (restored > 0) {
      console.log(
        `Rehydrated ${restored} received stamp UTXO(s) from persisted messages`,
      )
    }
    return restored
  }

  async profilePaymentRequest(address: string) {
    const addressLegacy = this.toAPIAddress(address)

    const url = `${this.url}/profiles/${addressLegacy}`
    return await pop.getPaymentRequest(url, 'put')
  }

  closeWebsocket() {
    const session = this.relaySocketSession
    this.relaySocketSession = undefined
    session?.stop()
  }

  setUpWebsocket(address: string | Address) {
    assert(this.token, 'missing tokenw hile setting up websocket')
    const addressLegacy = this.toAPIAddress(address)
    const context = this.captureReceiptContext()
    const events = this.events

    const url = new URL(`/ws/${addressLegacy}`, this.url)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set('access_token', this.token)
    const firstSocket = new WebSocket(url.toString())

    const previous = this.relaySocketSession
    if (previous?.mailbox === addressLegacy && previous.isCurrent()) {
      previous.replaceSocket(firstSocket)
      return
    }

    let closeSocket: (() => void) | undefined
    let reconnect: ReturnType<typeof setTimeout> | undefined
    let connected = false
    const retireSocket = () => {
      if (reconnect !== undefined) {
        clearTimeout(reconnect)
        reconnect = undefined
      }
      const close = closeSocket
      closeSocket = undefined
      const wasConnected = connected
      connected = false
      close?.()
      return wasConnected
    }
    const ownsSession = () => this.relaySocketSession === session
    const isCurrent = () => ownsSession() && context.isCurrent()
    const receiptContext = { ...context, isCurrent }

    const attachSocket = (socket: WebSocket) => {
      socket.binaryType = 'arraybuffer'
      let closed = false
      const ownsSocket = () => closeSocket === closeThisSocket
      const canReceive = () => !closed && ownsSocket() && isCurrent()
      const onMessage = (event: WebSocket.MessageEvent) => {
        if (!canReceive()) return
        let message: Message
        try {
          const buffer = event.data as ArrayBuffer
          message = Message.deserializeBinary(new Uint8Array(buffer))
        } catch {
          if (canReceive()) console.error('Unable to decode relay receipt')
          return
        }
        if (!canReceive()) return
        this.receiveAndSaveMessage(message, receiptContext)
          .then(finalizedMessage => {
            if (finalizedMessage && isCurrent()) {
              events.emit('receivedMessages', [finalizedMessage])
            }
          })
          .catch(() => {
            if (isCurrent()) console.error('Unable to process relay receipt')
          })
      }
      const onError = (err: WebSocket.ErrorEvent) => {
        if (canReceive()) events.emit('error', err)
      }
      const onOpen = () => {
        if (!canReceive()) return
        connected = true
        events.emit('opened')
      }
      const detachInput = () => {
        socket.removeEventListener('message', onMessage)
        socket.removeEventListener('open', onOpen)
      }
      const onClose = () => {
        const wasClosed = closed
        const wasCurrent = canReceive()
        closed = true
        detachInput()
        socket.removeEventListener('error', onError)
        socket.removeEventListener('close', onClose)
        if (wasClosed || !ownsSocket()) return
        if (wasCurrent) {
          connected = false
          events.emit('disconnected')
          // A listener may replace just the socket, or the whole session.
          if (!ownsSocket()) return
          if (isCurrent()) {
            const timer = setTimeout(() => {
              if (reconnect !== timer) return
              reconnect = undefined
              if (isCurrent()) attachSocket(new WebSocket(url.toString()))
              else if (ownsSession()) this.closeWebsocket()
            }, this.relayReconnectInterval)
            reconnect = timer
            return
          }
        }
        if (ownsSession()) this.closeWebsocket()
      }
      const closeThisSocket = () => {
        if (closed) return
        closed = true
        detachInput()
        // Node ws can emit an error when closing a pending handshake.
        // Keep its guarded error listener until the close event.
        socket.close()
      }
      closeSocket = closeThisSocket
      socket.addEventListener('message', onMessage)
      socket.addEventListener('error', onError)
      socket.addEventListener('open', onOpen)
      socket.addEventListener('close', onClose)
    }

    const session: RelaySocketSession = {
      mailbox: addressLegacy,
      isCurrent,
      replaceSocket(socket) {
        const wasConnected = retireSocket()
        attachSocket(socket)
        if (wasConnected) events.emit('disconnected')
      },
      stop() {
        if (retireSocket()) events.emit('disconnected')
      },
    }
    this.relaySocketSession = session
    attachSocket(firstSocket)
    // The new session owns the connection before any old notification.
    previous?.stop()
  }

  async getRawPayload(address: string, digest: Uint8Array) {
    assert(this.token, 'missing tokenw hile setting calling getRawPayload')
    const addressLegacy = this.toAPIAddress(address)

    const url = `${this.url}/payloads/${addressLegacy}`

    const hexDigest = Array.prototype.map
      .call(digest, x => ('00' + x.toString(16)).slice(-2))
      .join('')
    const response = await axios({
      method: 'get',
      url,
      headers: {
        Authorization: this.token,
      },
      params: {
        digest: hexDigest,
      },
      responseType: 'arraybuffer',
    })
    return response.data
  }

  async getPayload(address: string, digest: Uint8Array) {
    const addressLegacy = this.toAPIAddress(address)

    const rawPayload = await this.getRawPayload(addressLegacy, digest)
    const payload = Payload.deserializeBinary(rawPayload)
    return payload
  }

  async redeemStampForProof(digest: string) {
    assert(
      typeof digest === 'string',
      'message digest was not a string in redeemStampForProof',
    )
    const wallet = this.wallet
    assert(wallet, 'Wallet not available for stamp redemption test')

    const storage = wallet.storage
    const walletBinding = this.stampRestorationWalletBinding
    const restorationBinding = wallet.stampRestorationBinding
    const authBinding = this.stampProofAuthBinding
    const messageStore = this.messageStore
    const relayUrl = this.url
    const relayNetwork = this.networkName
    const walletNetwork = wallet.networkName
    const payloadConstructor = this.payloadConstructor
    const derivationNetwork = payloadConstructor.networkName
    const token = this.token
    const inputs: StampRestorationInputs = {
      wallet,
      identityPrivateKey: wallet.identityPrivKey,
      chronikClient: wallet.chronikClient,
    }
    const isCurrent = () =>
      this.wallet === wallet &&
      this.stampRestorationWalletBinding === walletBinding &&
      wallet.stampRestorationBinding === restorationBinding &&
      wallet.storage === storage &&
      wallet.identityPrivKey === inputs.identityPrivateKey &&
      wallet.chronikClient === inputs.chronikClient &&
      wallet.networkName === walletNetwork &&
      this.messageStore === messageStore &&
      this.url === relayUrl &&
      this.networkName === relayNetwork &&
      this.payloadConstructor === payloadConstructor &&
      payloadConstructor.networkName === derivationNetwork &&
      this.stampProofAuthBinding === authBinding &&
      this.token === token
    const contextChanged = 'Stamp redemption proof context changed'
    const assertCurrent = () => assert(isCurrent(), contextChanged)

    const message = await messageStore.getMessage(digest)
    assertCurrent()
    assert(message, 'Message not found for stamp redemption test')
    assert(
      !message.message.outbound,
      'Stamp redemption proof is only valid for a received message',
    )

    const persistedStampUtxos = message.message.outpoints.filter(
      outpoint => outpoint.type === 'stamp',
    )
    assert(
      persistedStampUtxos.length > 0,
      'No received stamp UTXO found on this message',
    )

    // Derive the stamp private key directly from the persisted message, then
    // ask Chronik for the canonical live XEC outpoint. Do not depend on a
    // cached wallet entry here: historical stale outpoint IDs may already have
    // been deleted from the wallet store during startup validation.
    assertCurrent()
    const derivedStamps = this.deriveReceivedStampKeys(
      digest,
      persistedStampUtxos,
      inputs,
      message,
    )
    assert(
      derivedStamps.length === persistedStampUtxos.length,
      'Unable to reconstruct the private key for the received stamp',
    )

    const stampUtxos: Utxo[] = []
    for (const item of derivedStamps) {
      assertCurrent()
      const resolved = await this.resolveLiveReceivedStamp(
        item.persistedStamp,
        item.privKey,
        inputs,
      )
      assertCurrent()
      assert(
        resolved,
        'The received stamp address has no matching unspent XEC output',
      )

      const persistedId = calcUtxoId(item.persistedStamp)
      const liveId = calcUtxoId(resolved)
      if (persistedId !== liveId) {
        console.log(
          'Corrected legacy Lotus-style stamp txid to canonical XEC txid',
          persistedId,
          '=>',
          liveId,
        )
      }
      stampUtxos.push(resolved)
    }

    const stampIds = new Set(stampUtxos.map(calcUtxoId))
    const supportUtxo = [...storage.getUtxoMap().values()].find(
      utxo =>
        utxo.type === 'p2pkh' &&
        !utxo.frozen &&
        !stampIds.has(calcUtxoId(utxo)) &&
        utxo.satoshis >= 1000,
    )
    assert(
      supportUtxo,
      'Redeem Stamp Test needs one ordinary Finney B wallet UTXO of at least 10 XEC to pay the transaction fee',
    )

    const stagedUtxos = [...stampUtxos, supportUtxo]
    assertCurrent()
    const checks = await wallet.checkAndFixUtxos(stagedUtxos)
    assertCurrent()
    assert(
      checks.every(check => check),
      'One of the redemption-test UTXOs is no longer unspent',
    )

    const randomChangeIdx = (wallet.changeKeys.length * Math.random()) << 0
    const changeKey = wallet.changeKeys[randomChangeIdx]
    assert(changeKey, 'No change key available for redemption test')

    const pubkey = changeKey.privKey.toPublicKey()
    const stampUtxoIds = stampUtxos.map(calcUtxoId)
    assertCurrent()
    const result = await wallet.forwardUTXOsToPubkey({
      utxos: stagedUtxos,
      pubkey,
      allowUnstoredUtxos: true,
    })
    const txid = result.transaction?.txid
    if (!isCurrent()) {
      if (txid) {
        throw new StaleStampProofResultError(txid)
      }
      throw new Error(contextChanged)
    }
    assert(txid, 'Unable to construct stamp redemption proof')

    console.log('FINNEY STAMP REDEMPTION PROOF SUCCESS', txid, stampUtxoIds)
    return { txid, stampUtxoIds }
  }

  deleteMessage(digest: string) {
    return this.deleteMessageWithOwner(digest)
  }

  private async deleteMessageWithOwner(
    digest: string,
    assertOwnerCurrent?: () => void,
  ) {
    assertOwnerCurrent?.()
    assert(
      typeof digest === 'string',
      'message digest was not a string in deleteMessage',
    )
    const wallet = this.wallet
    assert(wallet, 'Attempting to delete a message with no wallet available')

    const walletBinding = this.stampRestorationWalletBinding
    const authBinding = this.stampProofAuthBinding
    const restorationBinding = wallet.stampRestorationBinding
    const storage = wallet.storage
    const walletNetwork = wallet.networkName
    const messageStore = this.messageStore
    const relayUrl = this.url
    const relayNetwork = this.networkName
    const token = this.token
    const assertCurrent = () => {
      assertOwnerCurrent?.()
      assert(
        this.wallet === wallet &&
          this.stampRestorationWalletBinding === walletBinding &&
          wallet.stampRestorationBinding === restorationBinding &&
          wallet.storage === storage &&
          wallet.networkName === walletNetwork &&
          this.messageStore === messageStore &&
          this.url === relayUrl &&
          this.networkName === relayNetwork &&
          this.stampProofAuthBinding === authBinding &&
          this.token === token,
        'Message deletion context changed',
      )
    }

    const message = await messageStore.getMessage(digest)
    assertCurrent()
    assert(message, 'message not found?')

    // Send utxos to a change address
    const randomChangeIdx = (wallet.changeKeys.length * Math.random()) << 0
    const changeKey = wallet.changeKeys[randomChangeIdx]
    const utxos = message.message.outpoints
    const pubkey = changeKey.privKey.toPublicKey()
    assertCurrent()
    await wallet.forwardUTXOsToPubkey({ utxos, pubkey })
    assertCurrent()
    const address = wallet.myAddress
    assert(address, 'Missing address? Wallet not loaded.')
    const url = `${relayUrl}/messages/${this.toAPIAddress(address)}`
    assertCurrent()
    await axios({
      method: 'delete',
      url,
      headers: token
        ? {
            Authorization: token,
          }
        : undefined,
      params: {
        digest,
      },
    })
    assertCurrent()
    await messageStore.deleteMessage(digest)
    assertCurrent()
  }

  async putProfile(address: string, metadata: SignedPayload) {
    const addressLegacy = this.toAPIAddress(address)

    const rawProfile = metadata.serializeBinary()
    const url = `${this.url}/profiles/${addressLegacy}`
    await axios({
      method: 'put',
      url: url,
      headers: this.token
        ? {
            Authorization: this.token,
          }
        : undefined,
      data: rawProfile,
    })
  }

  async getMessages(
    address: string,
    startTime: number,
    endTime?: number,
    retries = 3,
  ): Promise<MessagePage | void> {
    const addressLegacy = this.toAPIAddress(address)

    const url = `${this.url}/messages/${addressLegacy}`
    try {
      const response = await axios({
        method: 'get',
        url: url,
        headers: this.token
          ? {
              Authorization: this.token,
            }
          : undefined,
        params: {
          start_time: startTime,
          end_time: endTime,
        },
        responseType: 'arraybuffer',
      })
      assert(response.status === 200, 'We should not be here')
      const messagePage = MessagePage.deserializeBinary(response.data)
      return messagePage
    } catch (err) {
      const response = getErrorResponse(err)
      if (response?.status !== 402) {
        throw err
      }

      if (retries === 0) {
        throw err
      }

      throw new Error(legacyPaymentDisabledMessage)
    }
  }

  async messagePaymentRequest(address: string) {
    const addressLegacy = this.toAPIAddress(address)

    const url = `${this.url}/messages/${addressLegacy}`
    return await pop.getPaymentRequest(url, 'get')
  }

  async sendPayment(paymentUrl: string, payment: Payment) {
    return await pop.sendPayment(paymentUrl, payment)
  }

  async pushMessages(address: string, messageSet: MessageSet) {
    const addressLegacy = this.toAPIAddress(address)

    const rawMetadata = messageSet.serializeBinary()
    const url = `${this.url}/messages/${addressLegacy}`
    await axios({
      method: 'put',
      url: url,
      data: rawMetadata,
    })
  }

  private relayErrorBody(err: unknown): string {
    try {
      const data = getErrorResponse(err)?.data
      if (typeof data === 'string') return data
      if (data instanceof ArrayBuffer) {
        return new TextDecoder().decode(new Uint8Array(data))
      }
      if (data instanceof Uint8Array) return new TextDecoder().decode(data)
      if (data && typeof data === 'object') return JSON.stringify(data)
      return String(data ?? '')
    } catch (_) {
      return '<unable to decode relay response>'
    }
  }

  async validateMessages(address: string, messageSet: MessageSet) {
    // This endpoint exists only in the localhost development relay. It performs
    // the relay's deterministic envelope/stamp checks without storing anything.
    if (!this.url.startsWith('http://127.0.0.1:31337')) return
    const addressLegacy = this.toAPIAddress(address)
    const rawMetadata = messageSet.serializeBinary()
    const url = `${this.url}/validate/messages/${addressLegacy}`
    await axios({
      method: 'put',
      url,
      data: rawMetadata,
    })
  }

  async pushMessagesWithRetry(
    address: string,
    messageSet: MessageSet,
    maxAttempts = 3,
  ) {
    let lastError: unknown
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.pushMessages(address, messageSet)
        return
      } catch (err) {
        lastError = err
        const status = getErrorResponse(err)?.status
        const body = this.relayErrorBody(err)
        console.error(
          `Relay delivery attempt ${attempt}/${maxAttempts} failed` +
            (status ? ` (HTTP ${status})` : ''),
          body,
        )
        // 4xx means the same envelope will not become valid by retrying. Most
        // importantly, never construct or pay a replacement stamp here.
        if (status && status >= 400 && status < 500) throw err
        if (attempt < maxAttempts) {
          await new Promise(resolve => setTimeout(resolve, 500 * attempt))
        }
      }
    }
    throw lastError
  }

  async sendMessageImpl({
    address,
    items,
    stampAmount,
    previousHash,
  }: {
    address: string
    items: MessageItem[]
    stampAmount: number
    previousHash?: string
  }) {
    const wallet = this.wallet
    assert(wallet, 'Trying to call sendMessageImply with wallet unset')
    const sourcePrivateKey = wallet?.identityPrivKey
    assert(sourcePrivateKey, 'Missing identityPrivateKey')
    const destinationPublicKey =
      address === wallet?.myAddress?.toCashAddress()
        ? wallet?.identityPrivKey?.publicKey
        : this.getPubKey(address)
    assert(destinationPublicKey, 'Unable to set destination public key')
    const senderAddress = this.wallet?.myAddress?.toCashAddress()
    assert(senderAddress, 'Unable to set senderAddress')

    const stagedUtxos: Utxo[] = []
    const outpoints: UIOutput[] = []
    const transactions: Transaction[] = []
    const entries: PayloadEntry[] = []

    // Construct payload
    for (const item of items) {
      assert(this.wallet, 'wallet missing while trying to construct a message')
      const [entry, entryTransactions, entryUtxos, entryOutpoints] =
        encodeEntry(item, destinationPublicKey, {
          wallet,
          messageConstructor: this.messageConstructor,
        })
      stagedUtxos.push(...entryUtxos)
      outpoints.push(...entryOutpoints)
      transactions.push(...entryTransactions)
      entries.push(entry)
    }

    // Construct payload
    const payload = new Payload()
    payload.setTimestamp(Date.now())
    payload.setEntriesList(entries)
    const plainTextPayload = payload.serializeBinary()

    // Construct message
    let stampBroadcasted = false
    let payloadDigestHex: string | undefined
    try {
      const { message, transactionBundle, payloadDigest } =
        this.messageConstructor.constructMessage(
          wallet,
          plainTextPayload,
          sourcePrivateKey,
          destinationPublicKey,
          stampAmount,
        )
      payloadDigestHex = payloadDigest.toString('hex')

      outpoints.push(
        ...transactionBundle
          .map(({ transaction, vouts, usedUtxos }) => {
            transactions.push(transaction)
            stagedUtxos.push(...usedUtxos)
            return vouts.map(
              vout =>
                ({
                  type: 'stamp',
                  txId: transaction.txid,
                  satoshis: transaction.outputs[vout].satoshis,
                  outputIndex: vout,
                } as UIStampOutput),
            )
          })
          .flat(1),
      )

      // Add localy
      this.events.emit('messageSending', {
        address,
        senderAddress,
        index: payloadDigestHex,
        items,
        outpoints,
        previousHash,
        transactions,
      })

      const messageSet = new MessageSet()
      messageSet.addMessages(message)

      const destinationAddress = destinationPublicKey
        .toAddress(this.networkName)
        .toCashAddress()
      const chronikClient = this.wallet?.chronikClient
      assert(chronikClient, 'Unable to get chronikClient')
      // Ensure all outpoints are on-chain before trying to send message. Don't
      // want to burn other transactions if our state is out of sync with the
      // blockchain.
      const checks = await wallet.checkAndFixUtxos(stagedUtxos)
      if (!checks.every(c => c)) {
        throw new Error('Invalid UTXOs found while trying to broadcast message')
      }

      // Local-development safety gate: prove that the relay accepts this exact
      // message/stamp envelope before broadcasting any XEC. This catches
      // deterministic HTTP 400 errors without spending funds.
      try {
        await this.validateMessages(destinationAddress, messageSet)
      } catch (err) {
        const status = getErrorResponse(err)?.status
        console.error(
          'Finney relay preflight rejected the message' +
            (status ? ` (HTTP ${status})` : ''),
          this.relayErrorBody(err),
        )
        throw err
      }

      const result = await chronikClient.broadcastTxs(
        transactions.map(tx => tx.toString()),
      )
      stampBroadcasted = true

      // CRITICAL SAFETY RULE: once the stamp transaction has been broadcast,
      // relay retries reuse this same serialized MessageSet. They must never
      // recurse into sendMessageImpl(), rebuild the payload, or create another
      // paid stamp.
      try {
        await this.pushMessagesWithRetry(destinationAddress, messageSet)
      } catch (err) {
        this.events.emit('messageSendError', {
          address,
          senderAddress,
          index: payloadDigestHex,
          items,
          outpoints,
          transactions,
          deliveryPending: true,
        })
        console.error(
          'STAMP BROADCAST SUCCEEDED; MESSAGE DELIVERY FAILED. No replacement stamp was created.',
          this.relayErrorBody(err),
        )
        throw err
      }

      // Persist the successful outbound message immediately. The relay delivers
      // it to the recipient, not back to the sender, so without this local
      // write A's sent history disappears after restart.
      const sentTime = Date.now()
      const persistedOutgoingMessage: ReceivedMessageWrapper = {
        outbound: true,
        senderAddress,
        copartyAddress: address,
        copartyPubKey: destinationPublicKey,
        index: payloadDigestHex,
        stampValue: outpoints
          .filter(outpoint => outpoint.type === 'stamp')
          .reduce((total, outpoint) => total + outpoint.satoshis, 0),
        message: Object.freeze({
          outbound: true,
          status: 'confirmed',
          items,
          serverTime: sentTime,
          receivedTime: sentTime,
          outpoints: outpoints as unknown as Utxo[],
          senderAddress,
          destinationAddress,
        }),
      }
      try {
        await this.messageStore.saveMessage(persistedOutgoingMessage)
      } catch (persistErr) {
        console.error('Unable to persist outbound message locally', persistErr)
      }

      this.events.emit('messageSent', {
        address,
        senderAddress,
        index: payloadDigestHex,
        items,
        outpoints,
        transactions,
      })
      // TODO: we shouldn't be dealing with this here. Leaky abstraction
      await Promise.all(
        stagedUtxos.map(utxo => wallet.deleteUtxo(calcUtxoId(utxo))),
      )
      return result.txids
    } catch (err) {
      console.error(
        'Finney message send failed:',
        this.relayErrorBody(err) || getErrorMessage(err),
      )
      if (!stampBroadcasted) {
        this.events.emit('messageSendError', {
          address,
          senderAddress,
          index: payloadDigestHex,
          items,
          outpoints,
          transactions,
        })
      }
    }
  }

  // Stub for original API
  // TODO: Fix clients to not use these APIs at all
  async sendMessage({
    address,
    text,
    replyDigest,
    stampAmount,
  }: {
    address: string
    text: string
    replyDigest?: string
    stampAmount: number
  }) {
    // Send locally
    const items: MessageItem[] = [
      {
        type: 'text',
        text,
      } as TextItem,
    ]
    if (replyDigest) {
      items.unshift({
        type: 'reply',
        payloadDigest: replyDigest,
      } as ReplyItem)
    }
    await this.sendMessageImpl({ address, items, stampAmount })
  }

  async sendStealthPayment({
    address,
    stampAmount,
    amount,
    memo,
  }: {
    address: string
    stampAmount: number
    amount: number
    memo: string
  }) {
    // Send locally
    const items: MessageItem[] = [
      {
        type: 'stealth',
        amount,
      },
    ]
    if (memo !== '') {
      items.push({
        type: 'text',
        text: memo,
      })
    }
    await this.sendMessageImpl({ address, items, stampAmount })
  }

  async sendImage({
    address,
    image,
    caption,
    replyDigest,
    stampAmount,
  }: {
    address: string
    image: string
    caption: string
    replyDigest?: string
    stampAmount: number
  }) {
    const items: MessageItem[] = [
      {
        type: 'image',
        image,
      },
    ]
    if (caption !== '') {
      items.push({
        type: 'text',
        text: caption,
      })
    }
    if (replyDigest) {
      items.unshift({
        type: 'reply',
        payloadDigest: replyDigest,
      })
    }

    await this.sendMessageImpl({ address, items, stampAmount })
  }

  // Stub for original API
  // TODO: Fix clients to not use these APIs at all
  async sendToPubKeyHash({
    address,
    amount,
  }: {
    address: string
    amount: number
  }) {
    // Send locally
    const items: MessageItem[] = [
      {
        type: 'p2pkh',
        address,
        amount,
      } as P2PKHSendItem,
    ]
    console.log(items)
    const myAddressStr = this.wallet?.myAddress?.toCashAddress()
    assert(myAddressStr, 'Unable to get myAddressString in sendToPubKeyHash')
    return this.sendMessageImpl({
      address: myAddressStr,
      items,
      stampAmount: 0,
    })
  }

  receiveSelfSend({ payload }: { payload: Payload }) {
    this.applySelfSend(payload, this.captureReceiptContext())
  }

  private applySelfSend(payload: Payload, context: ReceiptContext) {
    const { wallet, isCurrent } = context
    assert(wallet, 'wallet unset while handing receiveSelfSend')
    // Decode entries
    const entriesList = payload.getEntriesList()

    for (const index in entriesList) {
      const entry = entriesList[index]
      // If address data doesn't exist then add it
      const kind = entry.getKind()
      if (kind === 'p2pkh') {
        const entryData = entry.getBody()
        assert(typeof entryData !== 'string', 'entryData of wrong type')
        const p2pkhMessage = p2pkh.P2PKHEntry.deserializeBinary(entryData)

        // Add stealth outputs
        const transactionRaw = p2pkhMessage.getTransaction()
        const p2pkhTxRaw = Buffer.from(transactionRaw)
        const p2pkhTxR = new Transaction(p2pkhTxRaw)

        for (const input of p2pkhTxR.inputs) {
          // Don't add these outputs to our wallet. They're the other persons
          const utxoId = calcUtxoId({
            txId: input.prevTxId.toString('hex'),
            outputIndex: input.outputIndex,
          })
          if (!isCurrent()) {
            return
          }
          wallet.deleteUtxo(utxoId)
        }

        continue
      }
    }
  }

  private captureReceiptContext(): ReceiptContext {
    const {
      wallet,
      messageStore,
      payloadConstructor,
      networkName,
      displayNetwork,
      events,
      url,
      token,
    } = this
    const { stampRestorationWalletBinding, stampProofAuthBinding } = this
    const identityPrivateKey = wallet?.identityPrivKey
    const walletBinding = wallet?.stampRestorationBinding
    const storage = wallet?.storage
    const chronikClient = wallet?.chronikClient
    const walletNetwork = wallet?.networkName
    const derivationNetwork = payloadConstructor.networkName
    const isCurrent = () =>
      this.wallet === wallet &&
      this.stampRestorationWalletBinding === stampRestorationWalletBinding &&
      this.stampProofAuthBinding === stampProofAuthBinding &&
      this.messageStore === messageStore &&
      this.payloadConstructor === payloadConstructor &&
      payloadConstructor.networkName === derivationNetwork &&
      this.networkName === networkName &&
      this.displayNetwork === displayNetwork &&
      this.events === events &&
      this.url === url &&
      this.token === token &&
      wallet?.identityPrivKey === identityPrivateKey &&
      wallet?.stampRestorationBinding === walletBinding &&
      wallet?.storage === storage &&
      wallet?.chronikClient === chronikClient &&
      wallet?.networkName === walletNetwork

    return {
      wallet,
      storage,
      identityPrivateKey,
      messageStore,
      payloadConstructor,
      networkName,
      displayNetwork,
      isCurrent,
    }
  }

  private async receiveAndSaveMessage(
    rawMessage: Message,
    context = this.captureReceiptContext(),
  ): Promise<ReceivedMessageWrapper | null> {
    const { displayNetwork, messageStore, isCurrent } = context
    if (!isCurrent()) {
      return null
    }
    const receivedTime = Date.now()
    const parsedMessage = messageMixin(displayNetwork, rawMessage).parse()
    const digest = Buffer.from(parsedMessage.payloadDigest).toString('hex')
    let receiving = this.receivingMessages.get(digest)
    while (receiving) {
      // Wait for the old slot to drain without using its result under a new context.
      const sameContext = receiving.isCurrent()
      const finalized = sameContext
        ? await receiving.result
        : await receiving.result.then(() => null, () => null)
      if (!isCurrent() || (finalized && receiving.isCurrent())) {
        return null
      }
      receiving = this.receivingMessages.get(digest)
    }

    const result = Promise.resolve().then(async () => {
      const prepared = await this.receiveParsedMessage(
        parsedMessage,
        receivedTime,
        context,
        'save-bound',
      )
      if (!prepared || !isCurrent()) {
        return null
      }
      const { finalizedMessage, receivedStampPositions } = prepared
      await messageStore.saveMessage(
        receivedStampPositions.length > 0
          ? { ...finalizedMessage, receivedStampPositions }
          : finalizedMessage,
      )
      return isCurrent() ? finalizedMessage : null
    })
    const operation = { isCurrent, result }
    this.receivingMessages.set(digest, operation)
    try {
      const finalized = await result
      return isCurrent() ? finalized : null
    } finally {
      if (this.receivingMessages.get(digest) === operation) {
        this.receivingMessages.delete(digest)
      }
    }
  }

  async receiveMessage(
    rawMessage: Message,
    receivedTime = Date.now(),
  ): Promise<ReceivedMessageWrapper | null> {
    const context = this.captureReceiptContext()
    const { displayNetwork, isCurrent } = context
    const parsedMessage = messageMixin(displayNetwork, rawMessage).parse()
    const prepared = await this.receiveParsedMessage(
      parsedMessage,
      receivedTime,
      context,
    )
    return isCurrent() ? prepared?.finalizedMessage ?? null : null
  }

  private async receiveParsedMessage(
    preParsedMessage: ParsedMessage,
    receivedTime: number,
    context: ReceiptContext,
    mode: 'save-bound' | 'direct' = 'direct',
  ): Promise<PreparedReceipt | null> {
    const {
      wallet,
      messageStore,
      identityPrivateKey,
      payloadConstructor,
      networkName,
      displayNetwork,
      isCurrent,
    } = context
    if (!isCurrent()) {
      return null
    }
    const senderAddress = preParsedMessage.sourcePublicKey
      .toAddress(displayNetwork)
      .toCashAddress() // TODO: Make generic
    assert(wallet, 'Wallet not available when trying to receive message')
    const myAddress = wallet.myAddress?.toCashAddress()
    assert(myAddress, 'Address or wallet not set')
    const outbound = senderAddress === myAddress
    const serverTime = preParsedMessage.receivedTime
    const destinationAddress = preParsedMessage.destinationPublicKey
      .toAddress(displayNetwork)
      .toCashAddress()
    if (!outbound && destinationAddress !== myAddress) {
      return null
    }
    if (!outbound && !isRelayServerTime(serverTime)) {
      throw new Error('Invalid relay message server time')
    }
    assert(identityPrivateKey, 'No identity privkey set')

    // if this client sent the message, we already have the data and don't need to process it or get the payload again
    if (preParsedMessage.payloadDigest.length !== 0) {
      const payloadDigestHex = Array.prototype.map
        .call(preParsedMessage.payloadDigest, x =>
          ('00' + x.toString(16)).slice(-2),
        )
        .join('')
      const message = await messageStore.getMessage(payloadDigestHex)
      if (!isCurrent()) {
        return null
      }
      if (message) {
        console.log('Already have message', payloadDigestHex)
        // TODO: We really should handle unfreezing UTXOs here via a callback in the future.
        return null
      }
      console.log('Message not found locally', payloadDigestHex)
    }

    const getPayload = async (
      payloadDigest: Uint8Array,
      messagePayload: Uint8Array,
    ) => {
      if (messagePayload.length !== 0) {
        return messagePayload
      }
      try {
        return new Uint8Array(
          await this.getRawPayload(myAddress, payloadDigest),
        )
      } catch (err) {
        if (isCurrent()) console.error('Unable to fetch relay receipt payload')
        throw err
      }
    }

    // Get payload if serialized payload is missing
    // TODO: write a test that we actually use these payloads in the future.
    // :facepalm:
    const rawCipherPayload = await getPayload(
      preParsedMessage.payloadDigest,
      preParsedMessage.payload,
    )
    if (!isCurrent()) {
      return null
    }

    // If we had to fetch the payload, let's actually use it!
    preParsedMessage.payload = rawCipherPayload

    // Just to be clear that this is where the message is now valid.
    const parsedMessage = preParsedMessage

    const payloadDigest = Buffer.from(
      crypto.Hash.sha256(Buffer.from(rawCipherPayload)),
    )
    if (payloadDigest.compare(parsedMessage.payloadDigest) !== 0) {
      console.error(
        "Payload received doesn't match digest. Refusing to process message",
        payloadDigest,
        parsedMessage.payloadDigest,
      )
      return null
    }

    let rawPayload: Uint8Array
    try {
      rawPayload = outbound
        ? parsedMessage.openSelf(identityPrivateKey)
        : parsedMessage.open(identityPrivateKey)
    } catch {
      console.error('Unable to authenticate received message payload')
      return null
    }
    const payload = Payload.deserializeBinary(rawPayload)
    if (outbound && myAddress === destinationAddress) {
      this.applySelfSend(payload, context)
      return null
    }

    // Add UTXO
    const stampOutpoints = parsedMessage.stamp.getStampOutpointsList()
    const outpoints: Utxo[] = []
    const receivedStampPositions: ReceivedStampPosition[] = []

    const walletUtxos: Utxo[] = []
    const spentUtxoIds: string[] = []

    const stampRootHDPrivKey = payloadConstructor
      .constructStampHDPrivateKey(payloadDigest, identityPrivateKey)
      .deriveChild(44)
      .deriveChild(145)

    for (const [i, stampOutpoint] of stampOutpoints.entries()) {
      const stampTxRaw = Buffer.from(stampOutpoint.getStampTx())
      const stampTx = new Transaction(stampTxRaw)
      const txId = stampTx.txid
      const vouts = stampOutpoint.getVoutsList()
      const stampTxHDPrivKey = stampRootHDPrivKey.deriveChild(i)
      if (outbound) {
        for (const input of stampTx.inputs) {
          spentUtxoIds.push(
            calcUtxoId({
              txId: input.prevTxId.toString('hex'),
              outputIndex: input.outputIndex,
            }),
          )
        }
      }
      for (const [j, outputIndex] of vouts.entries()) {
        if (
          !Number.isInteger(outputIndex) ||
          outputIndex < 0 ||
          outputIndex >= stampTx.outputs.length
        ) {
          return null
        }
        const output = stampTx.outputs[outputIndex]
        const satoshis = output.satoshis
        if (!Number.isSafeInteger(satoshis) || satoshis <= 0) {
          return null
        }
        const address = output.script.toAddress(networkName)

        // Also note, we should use an HD key here.
        const outputPrivKey = stampTxHDPrivKey.deriveChild(j).privateKey

        // Network doesn't really matter here, just serves as a placeholder to avoid needing to compute the
        // HASH160(SHA256(point)) ourself
        // Also, ensure the point is compressed first before calculating the address so the hash is deterministic
        const computedAddress = new PublicKey(
          crypto.Point.pointToCompressed(outputPrivKey.toPublicKey().point),
        ).toAddress(networkName)
        if (
          !outbound &&
          !address.toBuffer().equals(computedAddress.toBuffer())
        ) {
          console.error('Invalid stamp address')
          return null
        }

        const stampOutput = {
          type: 'stamp',
          address: address.toCashAddress(),
          satoshis,
          txId,
          outputIndex,
        } as Utxo
        outpoints.push(stampOutput)
        if (!outbound) {
          receivedStampPositions.push({
            outpointId: calcUtxoId(stampOutput),
            transactionOrdinal: i,
            voutOrdinal: j,
          })
          walletUtxos.push({
            ...stampOutput,
            privKey: Object.freeze(outputPrivKey),
          })
        }
      }
    }

    // Decode entries
    const entriesList = payload.getEntriesList()
    const items: MessageItem[] = []
    for (const entry of entriesList) {
      const entryData = await decodeEntry(entry, outbound, {
        constructHDStealthPrivateKey: (publicKey: PublicKey) =>
          payloadConstructor.constructHDStealthPrivateKey(
            publicKey,
            identityPrivateKey,
          ),
        networkName,
      })
      if (entryData == null || !isCurrent()) {
        return null
      }
      const [messageItem, entryOutpoints, entryWalletUtxos] = entryData
      items.push(messageItem)
      outpoints.push(...entryOutpoints)
      walletUtxos.push(...entryWalletUtxos)
    }

    const validatedUtxos: { utxo: Utxo; confirmed: boolean }[] = []
    const outputIds = new Set<string>()
    if (!outbound) {
      for (const walletUtxo of walletUtxos) {
        const outputId = calcUtxoId(walletUtxo)
        if (outputIds.has(outputId)) {
          return null
        }
        outputIds.add(outputId)
        if (!isCurrent()) {
          return null
        }
        const validated = await this.validateReceivedOutput(walletUtxo)
        if (!validated || !isCurrent()) {
          return null
        }
        validatedUtxos.push(validated)
      }
    }

    const finalizeMessage = (): ReceivedMessageWrapper => {
      const valuedUtxos = outbound
        ? outpoints
        : validatedUtxos.map(({ utxo }) => utxo)
      const stampValue = valuedUtxos
        .filter(utxo => utxo.type === 'stamp')
        .reduce((total, utxo) => total + utxo.satoshis, 0)
      const stealthValue = valuedUtxos
        .filter(utxo => utxo.type === 'stealth')
        .reduce((total, utxo) => total + utxo.satoshis, 0)
      const newMsg: ReceivedMessage = {
        outbound,
        status:
          outbound ||
          (validatedUtxos.length > 0 &&
            validatedUtxos.every(({ confirmed }) => confirmed))
            ? 'confirmed'
            : 'pending',
        items,
        serverTime,
        receivedTime,
        outpoints,
        senderAddress,
        destinationAddress,
      }

      const copartyPubKey = outbound
        ? parsedMessage.destinationPublicKey
        : parsedMessage.sourcePublicKey
      const copartyAddress = copartyPubKey
        .toAddress(displayNetwork)
        .toCashAddress() // TODO: Make generic
      const payloadDigestHex = payloadDigest.toString('hex')
      const finalizedMessage = {
        outbound,
        senderAddress,
        copartyAddress,
        copartyPubKey,
        index: payloadDigestHex,
        stampValue,
        message: Object.freeze({
          ...newMsg,
          totalValue: stampValue + stealthValue,
        }),
      }
      return finalizedMessage
    }

    const effects: ReceiptWalletEffects = {
      incoming: validatedUtxos,
      spentUtxoIds,
    }
    if (mode === 'save-bound') {
      if (
        (effects.incoming.length || effects.spentUtxoIds.length) &&
        !(await this.settleReceiptWalletEffects(context, effects))
      ) {
        return null
      }
    } else {
      if (
        !isCurrent() ||
        !this.putReceivedOutputs(wallet, effects.incoming, isCurrent)
      ) {
        return null
      }
      for (const utxoId of effects.spentUtxoIds) {
        if (!isCurrent()) {
          return null
        }
        await wallet.deleteUtxo(utxoId)
      }
    }
    return isCurrent()
      ? { finalizedMessage: finalizeMessage(), receivedStampPositions }
      : null
  }

  private async settleReceiptWalletEffects(
    { storage, isCurrent }: ReceiptContext,
    { incoming, spentUtxoIds }: ReceiptWalletEffects,
  ): Promise<boolean> {
    if (!isCurrent()) {
      return false
    }
    const spentIds = [...new Set(spentUtxoIds)]
    assert(storage, 'Wallet storage unavailable for receipt')
    const settleReceivedOutputs = storage.settleReceivedOutputs
    const deleteByIdWithReceipt = storage.deleteByIdWithReceipt
    assert(
      !incoming.length || typeof settleReceivedOutputs === 'function',
      'Wallet receipt output settlement is unavailable',
    )
    assert(
      !spentIds.length || typeof deleteByIdWithReceipt === 'function',
      'Wallet receipt delete settlement is unavailable',
    )
    const spent = spentIds.map(id => {
      const row = storage.getById(id)
      return { id, row, snapshot: row && { ...row } }
    })

    if (!isCurrent()) {
      return false
    }
    if (incoming.length && settleReceivedOutputs) {
      const outcome = await settleReceivedOutputs.call(
        storage,
        incoming.map(({ utxo }) => utxo),
        isCurrent,
      )
      if (outcome === 'superseded') {
        return false
      }
      assert(
        outcome === 'settled',
        'Wallet receipt outputs did not settle: ' + outcome,
      )
    }

    if (deleteByIdWithReceipt) {
      for (const { id, row, snapshot } of spent) {
        if (!isCurrent()) {
          return false
        }
        const stored = storage.getById(id)
        assert(
          stored === row &&
            (!stored ||
              (snapshot &&
                calcUtxoId(stored) === id &&
                stored.txId === snapshot.txId &&
                stored.outputIndex === snapshot.outputIndex &&
                stored.address === snapshot.address &&
                stored.satoshis === snapshot.satoshis &&
                stored.type === snapshot.type &&
                stored.frozen === snapshot.frozen &&
                stored.privKey === snapshot.privKey)),
          'Wallet receipt spent row changed',
        )
        if (!isCurrent()) {
          return false
        }
        const admission = deleteByIdWithReceipt.call(storage, id)
        const settlement = admission?.settlement
        const projectionFailed = admission?.projectionFailed
        assert(
          settlement && typeof settlement.then === 'function',
          'Wallet receipt delete has no settlement',
        )
        try {
          await settlement
        } catch (cause) {
          if (projectionFailed === true) {
            const failure = new Error(
              'Wallet receipt delete and projection failed',
            ) as Error & { cause: unknown; projectionFailed: true }
            failure.cause = cause
            failure.projectionFailed = true
            throw failure
          }
          throw cause
        }
        assert(
          projectionFailed === false,
          'Wallet receipt delete projection failed',
        )
      }
    }
    return isCurrent()
  }

  private putReceivedOutputs(
    wallet: Wallet,
    incoming: ReceiptWalletEffects['incoming'],
    isCurrent: ReceiptContext['isCurrent'],
  ): boolean {
    const newUtxos: Utxo[] = []
    for (const { utxo } of incoming) {
      const tracked = wallet.storage.getById(calcUtxoId(utxo))
      if (tracked === undefined) {
        newUtxos.push(utxo)
        continue
      }
      if (
        tracked.txId !== utxo.txId ||
        tracked.outputIndex !== utxo.outputIndex ||
        tracked.address !== utxo.address ||
        tracked.satoshis !== utxo.satoshis ||
        tracked.type !== utxo.type
      ) {
        console.error('Conflicting tracked received output')
        return false
      }
    }
    for (const utxo of newUtxos) {
      if (!isCurrent()) {
        return false
      }
      wallet.putUtxo(utxo)
    }
    return true
  }

  async refresh() {
    const context = this.captureReceiptContext()
    const { wallet, messageStore, isCurrent } = context
    const assertCurrent = () => {
      if (!isCurrent()) {
        throw new StaleRelayRefreshError()
      }
    }
    const myAddressStr = wallet?.myAddress
      ? this.toAPIAddress(wallet?.myAddress)
      : undefined
    assert(myAddressStr, 'Missing wallet or myaddress')
    const lastReceived = await messageStore.mostRecentMessageTime()
    assertCurrent()
    console.log('refreshing', lastReceived, myAddressStr)
    const messagePage = await this.getMessages(myAddressStr, lastReceived)
    assertCurrent()
    assert(messagePage, 'no messagePage available?')
    const messageList = messagePage.getMessagesList()
    console.log('processing messages')
    const finalizedMessages: ReceivedMessageWrapper[] = []
    let batchFailed = false
    try {
      await pAll(
        messageList.map((message, index) => ({ message, index })),
        async ({ message, index }) => {
          const finalized = await this.receiveAndSaveMessage(message, context)
          if (finalized && isCurrent()) {
            finalizedMessages[index] = finalized
          }
        },
        20,
      )
    } catch {
      batchFailed = true
      if (isCurrent()) {
        console.error('Unable to process relay receipt batch')
      }
    }
    assertCurrent()
    const savedMessages = finalizedMessages.filter(Boolean)
    if (!batchFailed || savedMessages.length > 0) {
      try {
        this.events.emit('receivedMessages', savedMessages)
      } catch {
        if (isCurrent()) {
          console.error('Unable to notify received relay messages')
        }
      }
    }
    assertCurrent()
    // Sanity check after downloading in case relay server was ultimately out of sync with blockchain somehow.
    void wallet?.updateAllOutpoints().catch(() => {
      if (isCurrent()) {
        console.error('Unable to reconcile wallet outpoints after relay refresh')
      }
    })
    assertCurrent()
  }

  async updateProfile(
    idPrivKey: PrivateKey,
    profile: {
      name?: string
      bio?: string
      avatar?: string
    },
    acceptancePrice?: number,
  ) {
    const checkedPrice = acceptancePrice ?? defaultAcceptancePrice
    const priceFilter = this.messageConstructor.constructPriceFilter(
      true,
      checkedPrice,
      checkedPrice,
    )
    const metadata = this.messageConstructor.constructProfileMetadata(
      profile,
      priceFilter,
      idPrivKey,
    )
    await this.putProfile(
      idPrivKey.toAddress(this.networkName).toCashAddress().toString(),
      metadata,
    )
  }

  async wipeWallet(
    messageDeleter: (args: { address: string; payloadDigest: string }) => void,
  ) {
    const {
      wallet,
      messageStore,
      url,
      networkName,
      token,
      stampRestorationWalletBinding,
      stampProofAuthBinding,
    } = this
    const storage = wallet?.storage
    const walletNetwork = wallet?.networkName
    const restorationBinding = wallet?.stampRestorationBinding
    let current = true
    const isCurrent = () => {
      current =
        current &&
        this.wallet === wallet &&
        this.stampRestorationWalletBinding === stampRestorationWalletBinding &&
        this.stampProofAuthBinding === stampProofAuthBinding &&
        wallet?.storage === storage &&
        wallet?.networkName === walletNetwork &&
        wallet?.stampRestorationBinding === restorationBinding &&
        this.messageStore === messageStore &&
        this.url === url &&
        this.networkName === networkName &&
        this.token === token
      return current
    }
    const assertCurrent = () => {
      if (!isCurrent()) {
        throw new Error(
          'Wipe stopped because the wallet or relay context changed. Some messages may already have been deleted.',
        )
      }
    }

    const messageIterator = await messageStore.getIterator()
    if (!isCurrent()) {
      await messageIterator.return?.()
      assertCurrent()
    }

    // Todo, this rehydrate stuff is common to receiveMessage
    let messages: MessageWrapper[] = []
    const deleteMessage = async (messageWrapper: MessageWrapper) => {
      assertCurrent()
      const { index, copartyAddress } = messageWrapper
      try {
        console.log('remote deleting message', index)
        assertCurrent()
        await this.deleteMessageWithOwner(index, assertCurrent)

        assertCurrent()
        console.log('deleting message', index)
        assertCurrent()
        messageDeleter({ address: copartyAddress, payloadDigest: index })
        assertCurrent()
      } catch (err) {
        assertCurrent()
        console.log(err)
      }
    }

    for await (const messageWrapper of messageIterator) {
      assertCurrent()
      if (!messageWrapper.message) {
        continue
      }
      messages.push(messageWrapper)
      if ((messages.length + 1) % 500 === 0) {
        await pAll(messages, deleteMessage, 20)
        assertCurrent()
        messages = []
        // Allow other parts of the GUI/App to process
        await new Promise<void>(resolve => {
          setTimeout(() => {
            resolve()
          }, 0)
        })
        assertCurrent()
      }
    }
    assertCurrent()
    await pAll(messages, deleteMessage, 20)
    assertCurrent()
  }
}

export default RelayClient
