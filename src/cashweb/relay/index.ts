import axios from 'axios'
import { pairedWalletRecord } from '../../utils/paired-wallet'
import {
  inspectPairedBalance,
  maxSnapshotBytes,
  formatTestXec,
  pairedFeeAuthorization,
} from '../../utils/testnet-funding'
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
import {
  isLocalDevelopmentUrl,
  LOCAL_DEVELOPMENT_TOKEN,
} from '../../utils/local-development'
// TODO: Relay code should not depend on Stamp base code. Fix this import
import VCard from 'vcf'
import EventEmitter from 'events'
import { MessageConstructor } from './constructors'
import { entryToImage, maxProfileAvatarBytes } from './images'

import { PayloadConstructor } from './crypto'
import { messageMixin, type ParsedMessage } from './extension'
import {
  calcUtxoId,
  selectLiveReceivedOutpoint,
  selectLiveStampOutpoint,
} from '../wallet/helpers'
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
import { InsufficientFundsError, Wallet } from '../wallet'
import { Utxo } from '../types/utxo'
import {
  defaultAcceptancePrice,
  defaultRelayUrl,
  maxRelayMessageBytes,
} from 'src/utils/constants'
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
import { checkReviewedFee } from './reviewed-fee'
import { paidSendOwnerId } from './paid-send-owner.cjs'
import type {
  PaidSendEffects,
  PaidSendHistory,
  PreparedPaidSend,
  PaidSendOutcome,
  RelayPaidSendJournal,
} from './paid-send'

function relayMessageBytes(value: unknown): Uint8Array {
  if (
    !(value instanceof ArrayBuffer || ArrayBuffer.isView(value)) ||
    value.byteLength === 0 ||
    value.byteLength > maxRelayMessageBytes
  ) {
    throw new Error('Invalid relay message bytes')
  }
  return value instanceof ArrayBuffer
    ? new Uint8Array(value)
    : new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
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
  url: string
  isCurrent: () => boolean
}

type RelaySocketSession = {
  mailbox: string
  isCurrent: () => boolean
  replaceSocket: (socket: WebSocket) => void
  setPaymentPending: (pending: boolean) => void
  stop: () => void
}

type MessageSendRequest = {
  address: string
  items: MessageItem[]
  stampAmount: number
  previousHash?: string
  offlineFeeFunding?: string
  reviewPayment?: (quote: {
    recipient: string
    stampSats: number
    feeSats: number
    transactionIds: readonly string[]
    canExport?: boolean
  }) => Promise<boolean | 'export'>
}

type MessageSendOutcome =
  | { status: 'exported'; code: string; txid: string }
  | { status: 'confirmed'; txids: string[] }
  | { status: 'history-pending'; txids?: string[] }
  | {
      status: 'send-failed-before-payment'
      reason?: 'insufficient-funds' | 'preparation'
    }
  | {
      status:
        | 'submission-unknown'
        | 'delivery-pending'
        | 'owner-changed'
        | 'canceled'
    }

function offlineReviewCode(
  txid: string,
  feeSats: number,
  envelope: string,
  identity: PrivateKey,
) {
  const encoded = Buffer.from(envelope, 'hex')
  const [message] = MessageSet.deserializeBinary(encoded).getMessagesList()
  const [stampTx] = message.getStamp()!.getStampOutpointsList()
  const tx = new Transaction(Buffer.from(stampTx.getStampTx_asU8()))
  const sender = identity.toAddress('testnet').toCashAddress()
  assert(tx.txid === txid && tx.inputs.length > 0)
  const supplementary = tx.inputs.some(input => {
    assert(input.script.isPublicKeyHashIn())
    return input.script.toAddress('testnet').toCashAddress() !== sender
  })
  return JSON.stringify({
    format: supplementary
      ? 'finney-offline-fee-review-v2'
      : 'finney-offline-fee-review-v1',
    txid,
    feeSats,
    envelope: encoded.toString('base64'),
    ...(supplementary && {
      ownerSig: crypto.ECDSA.sign(
        pairedFeeAuthorization(txid, feeSats, encoded),
        identity,
      ).toString(),
    }),
  })
}

type ReceiptResult = {
  finalized: ReceivedMessageWrapper | null
  storedServerTime?: number
}

type ReceivingMessage = {
  isCurrent: ReceiptContext['isCurrent']
  result: Promise<ReceiptResult>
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
  if (
    !Array.isArray(annotation) ||
    annotation.length !== persistedStamps.length
  ) {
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

  const byOrdinal = new Map<
    number,
    { txId: string; outputs: Map<number, Utxo> }
  >()
  for (const row of annotation) {
    if (
      typeof row !== 'object' ||
      row === null ||
      Object.keys(row).length !== 3
    ) {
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

class IncompleteRelayRefreshError extends Error {
  constructor() {
    super('Relay receipt refresh is incomplete')
    this.name = 'IncompleteRelayRefreshError'
  }
}

class StaleStampProofResultError extends Error {
  constructor(readonly acceptedTxid: string) {
    super(
      'Stamp redemption was accepted. Its proof context is no longer current.',
    )
    this.name = 'StaleStampProofResultError'
  }
}

function getErrorResponse(err: unknown): { status: number } | undefined {
  if (typeof err !== 'object' || err === null || !('response' in err)) {
    return undefined
  }
  const response = (err as { response: unknown }).response
  if (
    typeof response !== 'object' ||
    response === null ||
    !('status' in response)
  ) {
    return undefined
  }
  const status = (response as { status: unknown }).status
  if (
    typeof status === 'number' &&
    Number.isInteger(status) &&
    status >= 100 &&
    status <= 599
  ) {
    return { status }
  }
  return undefined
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
    return this.decodeRelayData(
      addressLegacy,
      await this.getSignedProfile(addressLegacy),
    )
  }

  async getSignedProfile(address: string) {
    const addressLegacy = this.toAPIAddress(address)
    const url = `${this.url}/profiles/${addressLegacy}`
    const response = await axios({
      method: 'get',
      url,
      responseType: 'arraybuffer',
    })
    return SignedPayload.deserializeBinary(response.data)
  }

  decodeRelayData(addressLegacy: string, metadata: SignedPayload) {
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
    } catch {
      console.error('Unable to parse relay contact profile')
    }
    // const bio = vCard.data.note._data
    const bio = ''

    // Get avatar
    function isAvatar(entry: PayloadEntry) {
      return entry.getKind() === 'avatar'
    }
    const avatarEntry = entryList.find(isAvatar)
    const avatarDataURL =
      avatarEntry && entryToImage(avatarEntry, maxProfileAvatarBytes)

    const profile = {
      name,
      bio,
      avatar: avatarDataURL ?? '',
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
  private readonly getPaidSendJournal?: (owner: string) => RelayPaidSendJournal
  private relaySocketSession?: RelaySocketSession
  private paidSendRecoveryRunning = false
  private pendingPaidSendRecovery?: () => boolean

  constructor(
    url: string,
    wallet: Wallet,
    {
      networkName = 'testnet',
      relayReconnectInterval = 10_000,
      getPubKey,
      messageStore,
      getPaidSendJournal,
    }: {
      relayReconnectInterval?: number
      networkName?: string
      messageStore: MessageStore
      getPubKey: (address: string) => PublicKey | null
      getPaidSendJournal?: (owner: string) => RelayPaidSendJournal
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
    this.getPaidSendJournal = getPaidSendJournal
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
      Object.prototype.hasOwnProperty.call(
        storedMessage,
        'receivedStampPositions',
      )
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
      const stampTxHDPrivKey =
        stampRootHDPrivKey.deriveChild(transactionOrdinal)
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
    wallet: Wallet,
    checkMissingOutput?: () => boolean,
  ): Promise<{ utxo: Utxo; confirmed: boolean } | null> {
    const chronikClient = wallet.chronikClient
    assert(chronikClient, 'Chronik is unavailable while validating outputs')

    const expectedScript = Script.buildPublicKeyHashOut(output.address).toHex()
    const response = await chronikClient.address(output.address).utxos()
    const live = selectLiveReceivedOutpoint(response, expectedScript, output)
    if (live) return { utxo: output, confirmed: live.confirmed }
    if (live === null || !checkMissingOutput?.()) return null

    // A known spent or mismatched output is terminal. A transaction that
    // isn't visible yet must leave the refresh eligible for another attempt.
    const transaction = await chronikClient.tx(output.txId)
    if (
      transaction?.txid !== output.txId ||
      !Array.isArray(transaction.outputs)
    ) {
      throw new Error('Unable to determine receipt output status')
    }
    const indexed = transaction.outputs[output.outputIndex]
    if (!indexed) return null
    if (
      typeof indexed.outputScript !== 'string' ||
      typeof indexed.sats !== 'bigint'
    ) {
      throw new Error('Unable to determine receipt output status')
    }
    if (
      indexed.outputScript !== expectedScript ||
      indexed.sats !== BigInt(output.satoshis)
    ) {
      return null
    }
    if (
      /^[0-9a-f]{64}$/.test(indexed.spentBy?.txid ?? '') &&
      Number.isSafeInteger(indexed.spentBy?.outIdx) &&
      (indexed.spentBy?.outIdx ?? -1) >= 0
    ) {
      return null
    }
    throw new Error('Receipt output is not yet visible')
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
    const messageIterator = await (messageStore.getKeyBoundIterator?.() ??
      messageStore.getIterator())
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
            console.log('Received stamp is no longer unspent')
            continue
          }

          const persistedId = calcUtxoId(item.persistedStamp)
          const liveId = calcUtxoId(live)
          if (persistedId !== liveId) {
            console.log(
              'Resolved legacy received stamp to canonical XEC outpoint',
            )
          }

          if (frozenIds.has(liveId) || storage.getById(liveId) !== undefined) {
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
    const disposeSession = (session: RelaySocketSession) => () => {
      if (this.relaySocketSession === session) this.closeWebsocket()
    }

    const previous = this.relaySocketSession
    if (previous?.mailbox === addressLegacy && previous.isCurrent()) {
      previous.replaceSocket(firstSocket)
      return disposeSession(previous)
    }

    let closeSocket: (() => void) | undefined
    let reconnect: ReturnType<typeof setTimeout> | undefined
    let paymentRetry: ReturnType<typeof setTimeout> | undefined
    let paymentRetryDelay = 5000
    let connected = false
    const clearPaymentRetry = () => {
      if (paymentRetry !== undefined) clearTimeout(paymentRetry)
      paymentRetry = undefined
      paymentRetryDelay = 5000
    }
    const retireSocket = () => {
      clearPaymentRetry()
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
      let historyRetry: ReturnType<typeof setTimeout> | undefined
      const ownsSocket = () => closeSocket === closeThisSocket
      const canReceive = () => !closed && ownsSocket() && isCurrent()
      const catchUp = async (attempt = 0) => {
        if (!canReceive()) return
        try {
          await this.refreshMailbox(receiptContext)
        } catch (err) {
          if (!canReceive()) return
          const status = getErrorResponse(err)?.status
          if (
            attempt < 2 &&
            axios.isAxiosError(err) &&
            (!status || status >= 500 || status === 429)
          ) {
            historyRetry = setTimeout(
              () => void catchUp(attempt + 1),
              1000 * (attempt + 1),
            )
          } else {
            console.error('Unable to load missed relay messages')
          }
        }
      }
      const onMessage = (event: WebSocket.MessageEvent) => {
        if (!canReceive()) return
        let message: Message
        try {
          message = Message.deserializeBinary(relayMessageBytes(event.data))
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
        this.schedulePaidSendRecovery(canReceive)
        // Initial history is loaded by the page. After an interruption the
        // relay only pushes new arrivals, so fetch the missed interval.
        if (socket !== firstSocket) void catchUp()
      }
      const detachInput = () => {
        if (historyRetry !== undefined) clearTimeout(historyRetry)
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
          clearPaymentRetry()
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
      setPaymentPending: pending => {
        if (!pending) {
          // Another send can request a check while recovery is finishing.
          // Preserve that timer even if this pass found nothing to recover.
          paymentRetryDelay = 5000
          return
        }
        if (paymentRetry !== undefined || !connected || !isCurrent()) return
        paymentRetry = setTimeout(() => {
          paymentRetry = undefined
          if (connected && isCurrent()) this.schedulePaidSendRecovery(isCurrent)
        }, paymentRetryDelay)
        paymentRetryDelay = Math.min(paymentRetryDelay * 2, 60000)
      },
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
    return disposeSession(session)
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
      maxContentLength: maxRelayMessageBytes,
    })
    return relayMessageBytes(response.data)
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
        )
      }
      stampUtxos.push(resolved)
    }

    const stampIds = new Set(stampUtxos.map(calcUtxoId))
    const candidates = storage.getSpendableUtxos?.() ?? [
      ...storage.getUtxoMap().values(),
    ]
    const supportUtxo = candidates.find(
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
    await this.assertForwardingInputsAvailable(
      wallet,
      relayNetwork,
      stagedUtxos,
      assertCurrent,
    )
    assertCurrent()
    const result = await wallet.forwardUTXOsToPubkey({
      utxos: stagedUtxos,
      pubkey,
      allowUnstoredUtxos: true,
      assertAuthorization: assertCurrent,
    })
    const txid = result.transaction?.txid
    if (!isCurrent()) {
      if (txid) {
        throw new StaleStampProofResultError(txid)
      }
      throw new Error(contextChanged)
    }
    assert(txid, 'Unable to construct stamp redemption proof')

    console.log('Stamp redemption proof completed')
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
    await this.assertForwardingInputsAvailable(
      wallet,
      relayNetwork,
      utxos,
      assertCurrent,
    )
    assertCurrent()
    await wallet.forwardUTXOsToPubkey({
      utxos,
      pubkey,
      assertAuthorization: assertCurrent,
    })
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

  async putProfile(
    address: string,
    metadata: SignedPayload,
    authorization: 'configured' | 'local-development' = 'configured',
  ) {
    const local = authorization === 'local-development'
    if (local) {
      assert(
        isLocalDevelopmentUrl(this.url),
        'Local profile authorization requires a loopback relay',
      )
      assert(
        LOCAL_DEVELOPMENT_TOKEN,
        'Local profile authorization is unavailable',
      )
    }
    const token = local ? LOCAL_DEVELOPMENT_TOKEN : this.token
    const addressLegacy = this.toAPIAddress(address)

    const rawProfile = metadata.serializeBinary()
    const url = `${this.url}/profiles/${addressLegacy}`
    await axios({
      method: 'put',
      url: url,
      headers: token
        ? {
            Authorization: token,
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
    const pairedHost =
      this.networkName === 'testnet' &&
      this.url === defaultRelayUrl &&
      isLocalDevelopmentUrl(this.url) &&
      LOCAL_DEVELOPMENT_TOKEN
    await axios({
      method: 'put',
      url: url,
      headers: pairedHost
        ? { Authorization: LOCAL_DEVELOPMENT_TOKEN }
        : undefined,
      data: rawMetadata,
    })
  }

  async validateMessages(address: string, messageSet: MessageSet) {
    // This endpoint exists only in the localhost development relay. It performs
    // the relay's deterministic envelope/stamp checks without storing anything.
    const relayUrl = new URL(this.url)
    if (relayUrl.protocol !== 'http:' || relayUrl.hostname !== '127.0.0.1')
      return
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
    assertOwner?: () => void,
  ) {
    let lastError: unknown
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      assertOwner?.()
      try {
        await this.pushMessages(address, messageSet)
        return
      } catch (err) {
        lastError = err
        const status = getErrorResponse(err)?.status
        console.error(
          `Relay delivery attempt ${attempt}/${maxAttempts} failed` +
            (status ? ` (HTTP ${status})` : ''),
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

  private paidSendJournal(senderAddress: string, networkName: string) {
    if (!this.getPaidSendJournal) return undefined
    const owner = paidSendOwnerId(senderAddress, networkName, this.url)
    const journal = this.getPaidSendJournal(owner)
    assert(journal.owner === owner, 'Paid-send journal owner mismatch')
    return journal
  }

  private async assertForwardingInputsAvailable(
    wallet: Wallet,
    networkName: string,
    outputs: readonly Utxo[],
    assertCurrent: () => void,
  ) {
    if (!this.getPaidSendJournal || outputs.length === 0) return
    assertCurrent()
    const sender = wallet.myAddress?.toCashAddress()
    assert(sender, 'Unable to verify paid-send owner')
    const journal = this.paidSendJournal(sender, networkName)
    assert(journal, 'Unable to verify paid-send journal')
    const pending = await journal.pendingOutpointIds()
    assertCurrent()
    const reserved = new Set(pending.map(id => id.toLowerCase()))
    assert(
      outputs.every(output => !reserved.has(calcUtxoId(output).toLowerCase())),
      'Wallet outpoint is reserved for a paid send',
    )
  }

  private decodePaidSendEnvelope(envelope: string): MessageSet {
    const messageSet = MessageSet.deserializeBinary(
      Buffer.from(envelope, 'hex'),
    )
    assert(
      messageSet.getMessagesList().length === 1 &&
        Buffer.from(messageSet.serializeBinary()).toString('hex') === envelope,
      'Paid-send envelope changed during decoding',
    )
    return messageSet
  }

  async reviewPairedBalance(text: string, owner: string, peer: string) {
    return (await this.verifyPairedWalletFunds(text, owner, peer)).observation
  }

  private async verifyPairedWalletFunds(
    text: string,
    owner: string,
    peer: string,
  ) {
    const context = this.captureReceiptContext()
    const wallet = context.wallet
    assert(
      wallet &&
        context.networkName === 'testnet' &&
        wallet.myAddress?.toCashAddress() === owner &&
        text.length <= maxSnapshotBytes,
    )
    const record = JSON.parse(text)
    const { funding, outputs } = inspectPairedBalance(record, owner, peer)
    const current = () =>
      assert(context.isCurrent() && wallet.myAddress?.toCashAddress() === owner)
    const coins = new Map<string, bigint>()
    const inputs: Utxo[] = []
    let change = BigInt(0)
    let stamps = BigInt(0)
    for (const coin of record.funding.outputs) {
      coins.set(coin.txid + ':' + coin.outIdx, BigInt(coin.sats))
    }
    // HD change must be derivable by this wallet. An incoming stamp must
    // also match the authenticated local message and its re-derived key.
    const stampGroups = new Map<string, Map<string, Utxo>>()
    for (const coin of outputs) {
      const id = coin.txid + ':' + coin.index
      let signingKey: PrivateKey | undefined
      if (coin.kind === 'stamp') {
        if (!stampGroups.has(coin.digest)) {
          const row = await context.messageStore.getMessage(coin.digest)
          current()
          assert(
            row &&
              row.index === coin.digest &&
              !row.outbound &&
              !row.message.outbound &&
              row.senderAddress === peer &&
              row.message.senderAddress === peer &&
              row.message.destinationAddress === owner &&
              ['confirmed', 'host-confirmed'].includes(row.message.status),
            'Awaiting authenticated paired history',
          )
          const stamps = row.message.outpoints.filter(
            out => out.type === 'stamp',
          )
          const derived = this.deriveReceivedStampKeys(
            coin.digest,
            stamps,
            undefined,
            row,
          )
          assert(derived.length === stamps.length && derived.length > 0)
          stampGroups.set(
            coin.digest,
            new Map(
              derived.map(({ persistedStamp: out, privKey }) => [
                out.txId + ':' + out.outputIndex,
                { ...out, privKey },
              ]),
            ),
          )
        }
        const stamp = stampGroups.get(coin.digest)!.get(id)
        assert(
          stamp?.address === coin.address && stamp.satoshis === coin.sats,
          'Paired stamp ownership mismatch',
        )
        signingKey = stamp.privKey
      } else {
        assert(wallet.changeKeys.length > 0, 'Wallet change keys unavailable')
        const key = wallet.addressDataByPkh.get(
          new Address(coin.address).hashBuffer.toString('hex'),
        )
        if (!key?.change || key.address !== coin.address) continue
        signingKey = key.privKey
      }
      if (coin.address === owner) assert(coins.has(id) === coin.unspent)
      if (coin.unspent && !coins.has(id)) {
        assert(signingKey)
        inputs.push({
          address: coin.address,
          privKey: signingKey,
          txId: coin.txid,
          outputIndex: coin.index,
          satoshis: coin.sats,
          type: coin.kind === 'stamp' ? 'stamp' : 'p2pkh',
        })
        const sats = BigInt(coin.sats)
        coins.set(id, sats)
        if (coin.kind === 'stamp') stamps += sats
        else change += sats
      }
    }
    current()
    const total = [...coins.values()].reduce(
      (sum, sats) => sum + sats,
      BigInt(0),
    )
    return {
      inputs,
      observation: {
        owner,
        peer,
        tipHeight: funding.tipHeight,
        tipHash: record.funding.tipHash as string,
        observedAt: funding.observedAt,
        count: coins.size,
        transfers: record.transfers.length as number,
        amount: formatTestXec(total),
        change: formatTestXec(change),
        stamps: formatTestXec(stamps),
        receiving: funding.testXec,
      },
    }
  }

  // Only return the selected sender's already-paid ciphertext. This path
  // does not contact the relay, sign, or submit a payment.
  async readReviewedMessage(digest: string, recipient: string) {
    const context = this.captureReceiptContext()
    const sender = context.wallet?.myAddress?.toCashAddress()
    assert(
      context.networkName === 'testnet' &&
        sender &&
        /^[a-f0-9]{64}$/.test(digest),
    )
    const row = await context.messageStore.getMessage(digest)
    assert(context.isCurrent(), 'Wallet changed while reading the message')
    if (!row?.reviewedEnvelope) return
    assert(
      row.index === digest &&
        row.outbound &&
        row.message.outbound &&
        row.message.status === 'confirmed' &&
        row.senderAddress === sender &&
        row.message.destinationAddress === recipient,
      'Unexpected outgoing message',
    )
    const set = this.decodePaidSendEnvelope(row.reviewedEnvelope)
    const parsed = messageMixin(
      context.networkName,
      set.getMessagesList()[0],
    ).parse()
    assert(
      parsed.scheme === 1 &&
        parsed.payload.length > 0 &&
        Buffer.from(parsed.payloadDigest).toString('hex') === digest &&
        parsed.sourcePublicKey.toAddress('testnet').toCashAddress() ===
          sender &&
        parsed.destinationPublicKey.toAddress('testnet').toCashAddress() ===
          recipient,
      'Unexpected encrypted message',
    )
    const stamps = parsed.stamp.getStampOutpointsList()
    assert(stamps.length === 1, 'Expected a single reviewed stamp')
    const tx = new Transaction(Buffer.from(stamps[0].getStampTx_asU8()))
    const outputs = row.message.outpoints
    const indices = stamps[0].getVoutsList()
    assert(
      outputs.length > 0 &&
        indices.length === outputs.length &&
        new Set(indices).size === indices.length &&
        indices.every((index, i) => {
          const output = outputs[i]
          return (
            output.type === 'stamp' &&
            output.txId === tx.txid &&
            output.outputIndex === index &&
            tx.outputs[index]?.satoshis === output.satoshis
          )
        }) &&
        outputs.reduce((sum, output) => sum + output.satoshis, 0) === 546,
      'Unexpected reviewed stamp outputs',
    )
    return { txid: tx.txid, envelope: set.serializeBinary() }
  }

  private async lookupPaidSendTransactions(
    wallet: Wallet,
    txids: string[],
    assertOwner: PaidSendEffects['assertOwner'],
  ) {
    const chronikClient = wallet.chronikClient
    assert(chronikClient, 'Unable to get chronikClient')
    const accepted: string[] = []
    for (const txid of txids) {
      assertOwner()
      const tx = await chronikClient.tx(txid)
      assertOwner()
      if (tx.txid === txid) accepted.push(txid)
    }
    return accepted
  }

  async hasPendingPairedExport(owner: string, peer: string) {
    const context = this.captureReceiptContext()
    const current = () =>
      typeof window !== 'undefined' &&
      window.offlineReceiptOwner === owner &&
      context.wallet?.myAddress?.toCashAddress() === owner &&
      context.isCurrent()
    if (context.networkName !== 'testnet' || !current()) return false
    try {
      const journal = this.paidSendJournal(owner, context.networkName)
      const pending = await journal?.pendingExports?.(peer)
      return current() && !!pending?.length
    } catch {
      return false
    }
  }

  async pendingSignedPayments(recipient: string) {
    const context = this.captureReceiptContext()
    const sender = context.wallet?.myAddress?.toCashAddress()
    if (context.networkName !== 'testnet' || !sender) return []
    const journal = this.paidSendJournal(sender, context.networkName)
    const rows = (await journal?.pendingExports?.(recipient)) ?? []
    assert(context.isCurrent())
    return rows.map(send => {
      const feeSats = send.offlineFeeSats
      assert(
        feeSats !== undefined &&
          send.history.senderAddress === sender &&
          send.destination === recipient,
      )
      return {
        txid: send.txids[0],
        feeSats,
        code: offlineReviewCode(
          send.txids[0],
          feeSats,
          send.envelope,
          context.identityPrivateKey!,
        ),
      }
    })
  }

  private async materializePaidSendHistory(
    history: PaidSendHistory,
    sender: string,
    networkName: string,
    wallet: Wallet,
    assertOwner: PaidSendEffects['assertOwner'],
    save: (message: ReceivedMessageWrapper) => Promise<void>,
  ) {
    const { copartyPubKey: encodedKey, spentOutpointIds, ...message } = history
    const copartyPubKey = new PublicKey(encodedKey)
    const storage = wallet.storage
    assert(
      message.outbound === true &&
        message.message.outbound === true &&
        message.message.status === 'confirmed' &&
        message.senderAddress === sender &&
        message.message.senderAddress === sender &&
        message.message.destinationAddress ===
          copartyPubKey.toAddress(networkName).toCashAddress() &&
        Array.isArray(spentOutpointIds) &&
        spentOutpointIds.every(
          id => typeof id === 'string' && /^[0-9a-f]{64}_[0-9]+$/i.test(id),
        ),
      'Invalid paid-send history owner or spent outpoints',
    )
    assert(
      storage.deleteByIdWithReceipt,
      'Wallet store does not support paid-send recovery',
    )
    assertOwner()
    await save({ ...message, copartyPubKey })
    for (const id of new Set(spentOutpointIds)) {
      assertOwner()
      const { settlement, projectionFailed } = storage.deleteByIdWithReceipt(
        id,
        { sync: true },
      )
      await settlement
      assertOwner()
      assert(!projectionFailed, 'Unable to update wallet after paid send')
    }
  }

  schedulePaidSendRecovery(isAdmitted: () => boolean = () => true) {
    if (!this.getPaidSendJournal || !this.token || !isAdmitted()) return
    const context = this.captureReceiptContext()
    const isCurrent = () => isAdmitted() && context.isCurrent()
    if (this.paidSendRecoveryRunning) {
      this.pendingPaidSendRecovery = isCurrent
      return
    }
    this.paidSendRecoveryRunning = true
    void this.recoverPaidSends(isCurrent)
      .then(outcomes => {
        if (isCurrent()) {
          this.relaySocketSession?.setPaymentPending(
            outcomes.some(
              row =>
                row.outcome === 'pending' ||
                row.outcome === 'exported' ||
                row.outcome === 'submission-unknown',
            ),
          )
        }
      })
      .catch(() => {
        if (isCurrent()) console.error('Unable to recover protected paid sends')
      })
      .finally(() => {
        this.paidSendRecoveryRunning = false
        const retry = this.pendingPaidSendRecovery
        this.pendingPaidSendRecovery = undefined
        if (retry) this.schedulePaidSendRecovery(retry)
      })
  }

  async recoverPaidSends(isAdmitted: () => boolean = () => true) {
    const context = this.captureReceiptContext()
    const { wallet, networkName, messageStore } = context
    const isCurrent = () => isAdmitted() && context.isCurrent()
    const sender = wallet?.myAddress?.toCashAddress()
    if (!wallet || !sender) return []
    const journal = this.paidSendJournal(sender, networkName)
    if (!journal) return []
    const storage = wallet.storage
    const releaseInputs =
      storage.releaseUnsubmittedPaidSendInputs?.bind(storage)
    const assertOwner = () =>
      assert(
        isCurrent() && wallet.myAddress?.toCashAddress() === sender,
        'Message send owner changed',
      )
    let restoredHistory: ReceivedMessageWrapper | undefined
    const effects: PaidSendEffects = {
      assertOwner,
      confirmExport: async send => {
        if (
          networkName !== 'testnet' ||
          !isLocalDevelopmentUrl(context.url) ||
          !LOCAL_DEVELOPMENT_TOKEN
        )
          return false
        const txid = send.txids[0]
        const response = await fetch(
          new URL('/paired-payment/' + sender + '/' + txid, context.url),
          {
            headers: { Authorization: LOCAL_DEVELOPMENT_TOKEN },
            redirect: 'error',
            cache: 'no-store',
          },
        )
        if (response.status === 404) return false
        assert(response.ok, 'Unable to read host payment confirmation')
        const row = await response.json()
        assertOwner()
        return (
          row.network === 'ectest' &&
          row.sender === sender &&
          row.recipient === send.destination &&
          row.txid === txid &&
          Number.isSafeInteger(row.height) &&
          row.height > 0 &&
          row.envelopeSha256 ===
            crypto.Hash.sha256(Buffer.from(send.envelope, 'hex')).toString(
              'hex',
            )
        )
      },
      releaseUnsubmittedInputs: releaseInputs
        ? (id, outpoints) => releaseInputs(id, outpoints, isCurrent)
        : undefined,
      submit: async () => {
        throw new Error('Recovery cannot submit payments')
      },
      lookupAccepted: ids =>
        this.lookupPaidSendTransactions(wallet, ids, assertOwner),
      deliver: (destination, envelope) =>
        this.pushMessagesWithRetry(
          destination,
          this.decodePaidSendEnvelope(envelope),
          3,
          assertOwner,
        ),
      materializeHistory: history =>
        this.materializePaidSendHistory(
          history,
          sender,
          networkName,
          wallet,
          assertOwner,
          async message => {
            await messageStore.saveMessage(message, { sync: true })
            restoredHistory = message
          },
        ),
    }
    const outcomes: { id: string; outcome: PaidSendOutcome | 'pending' }[] = []
    if (releaseInputs) {
      // The journal can retain a terminal cancellation even if the renderer
      // loses the wallet release. Reapply it only to still-tagged inputs.
      const tagged = new Map<string, string[]>()
      for (const [outpoint, output] of storage.getUtxoMap()) {
        const id = output.paidSendReservation
        if (!id) continue
        const outpoints = tagged.get(id)
        if (outpoints) outpoints.push(outpoint)
        else tagged.set(id, [outpoint])
      }
      for (const [id, outpoints] of tagged) {
        assertOwner()
        if (!(await journal.isCanceled(id))) continue
        assertOwner()
        try {
          await releaseInputs(id, outpoints, isCurrent)
          outcomes.push({ id, outcome: 'canceled' })
        } catch {
          outcomes.push({ id, outcome: 'pending' })
        }
        assertOwner()
      }
    }
    for (const id of await journal.pendingIds()) {
      assertOwner()
      restoredHistory = undefined
      let outcome: PaidSendOutcome | 'pending'
      try {
        outcome = await journal.run(id, effects, { allowSubmission: false })
      } catch {
        outcome = 'pending'
      }
      assertOwner()
      outcomes.push({ id, outcome })
      if (outcome === 'complete' && restoredHistory) {
        try {
          this.events.emit('paidSendRecovered', restoredHistory)
        } catch {
          console.error('Unable to display recovered send')
        }
      }
    }
    assertOwner()
    return outcomes
  }

  async sendMessageImpl(request: MessageSendRequest) {
    const outcome = await this.sendWithOutcome(request)
    return 'txids' in outcome ? outcome.txids : undefined
  }

  private async sendWithOutcome({
    address,
    items: requestedItems,
    stampAmount,
    previousHash,
    reviewPayment,
    offlineFeeFunding,
  }: MessageSendRequest): Promise<MessageSendOutcome> {
    const items = requestedItems.map(item => ({ ...item }))
    const {
      wallet,
      identityPrivateKey: sourcePrivateKey,
      networkName,
      messageStore,
      isCurrent: isReceiptCurrent,
    } = this.captureReceiptContext()
    assert(wallet, 'Trying to call sendMessageImpl with wallet unset')
    assert(sourcePrivateKey, 'Missing identityPrivateKey')
    const chronikClient = wallet.chronikClient
    const messageConstructor = this.messageConstructor
    const senderAddress = wallet.myAddress?.toCashAddress()
    assert(senderAddress, 'Unable to set senderAddress')
    const isCurrent = () =>
      isReceiptCurrent() &&
      this.messageConstructor === messageConstructor &&
      wallet.myAddress?.toCashAddress() === senderAddress
    const assertOwner = () => assert(isCurrent(), 'Message send owner changed')
    const destinationPublicKey =
      address === wallet.myAddress?.toCashAddress()
        ? sourcePrivateKey.publicKey
        : this.getPubKey(address)
    assert(destinationPublicKey, 'Unable to set destination public key')

    const stagedUtxos: Utxo[] = []
    const outpoints: UIOutput[] = []
    const transactions: Transaction[] = []
    const entries: PayloadEntry[] = []
    const plannedInputs =
      this.getPaidSendJournal || reviewPayment ? new Set<string>() : undefined
    let submissionAttempted = false
    let stampBroadcasted = false
    let deliveryAttempted = false
    let deliveryKnown = false
    let outcomeReported = false
    let payloadDigestHex: string | undefined
    try {
      assertOwner()
      const previewOnly = offlineFeeFunding !== undefined
      if (previewOnly) assert(plannedInputs && reviewPayment && stampAmount > 0)
      if (offlineFeeFunding !== undefined)
        assert(offlineFeeFunding.length <= maxSnapshotBytes)
      const fundingData =
        offlineFeeFunding === undefined ? null : JSON.parse(offlineFeeFunding)
      const pairedRecord =
        fundingData?.format === 'finney-testnet-paired-balance-v1'
          ? fundingData
          : null
      const verified = pairedRecord
        ? await this.verifyPairedWalletFunds(
            offlineFeeFunding!,
            senderAddress,
            address,
          )
        : null
      const checkMounted = async () => {
        if (!pairedRecord) return
        const mounted = await pairedWalletRecord('balance', senderAddress)
        assert(
          mounted === offlineFeeFunding,
          'Paired media changed during review',
        )
        assertOwner()
      }
      assertOwner()
      const construct =
        previewOnly && plannedInputs
          ? wallet.offlineFeePlanner(
              plannedInputs,
              pairedRecord
                ? JSON.stringify(pairedRecord.funding)
                : offlineFeeFunding,
              verified?.inputs,
            )
          : <T>(build: () => T) =>
              plannedInputs
                ? wallet.withPlannedTransactionInputs(plannedInputs, build)
                : build()
      const isPaid =
        Boolean(stampAmount) ||
        items.some(item => item.type === 'p2pkh' || item.type === 'stealth')
      const paymentJournal = isPaid
        ? this.paidSendJournal(senderAddress, networkName)
        : undefined
      if (paymentJournal && plannedInputs) {
        if (previewOnly && reviewPayment) {
          const pending = await paymentJournal.pendingExports?.(address)
          const existing = pending?.find(
            send =>
              send.history.stampValue === stampAmount &&
              JSON.stringify(send.history.message.items) ===
                JSON.stringify(items),
          )
          if (existing && existing.offlineFeeSats !== undefined) {
            assertOwner()
            if (verified) {
              const available = new Set(
                verified.inputs.map(coin => calcUtxoId(coin).toLowerCase()),
              )
              for (const coin of pairedRecord.funding.outputs)
                available.add(
                  calcUtxoId({
                    txId: coin.txid,
                    outputIndex: coin.outIdx,
                  }).toLowerCase(),
                )
              assert(
                existing.history.spentOutpointIds.every(id =>
                  available.has(id.toLowerCase()),
                ),
                'Pending payment funds have changed',
              )
            }
            const feeSats = existing.offlineFeeSats
            const approved = await reviewPayment({
              recipient: address,
              stampSats: stampAmount,
              feeSats,
              transactionIds: existing.txids,
              canExport: true,
            })
            assertOwner()
            if (approved === 'export') await checkMounted()
            return approved === 'export'
              ? {
                  status: 'exported',
                  txid: existing.txids[0],
                  code: offlineReviewCode(
                    existing.txids[0],
                    feeSats,
                    existing.envelope,
                    sourcePrivateKey,
                  ),
                }
              : { status: 'canceled' }
          }
        }
        // The protected journal still knows these inputs if a wallet-store
        // reservation was lost. Keep them out of a new paid-send plan.
        const pendingInputs = await paymentJournal.pendingOutpointIds()
        assertOwner()
        for (const id of pendingInputs) plannedInputs.add(id.toLowerCase())
      }
      for (const item of items) {
        assertOwner()
        const [entry, entryTransactions, entryUtxos, entryOutpoints] =
          construct(() =>
            encodeEntry(item, destinationPublicKey, {
              wallet,
              messageConstructor,
            }),
          )
        stagedUtxos.push(...entryUtxos)
        outpoints.push(...entryOutpoints)
        transactions.push(...entryTransactions)
        entries.push(entry)
      }
      const payload = new Payload()
      payload.setTimestamp(Date.now())
      payload.setEntriesList(entries)
      const plainTextPayload = payload.serializeBinary()
      const { message, transactionBundle, payloadDigest } = construct(() =>
        messageConstructor.constructMessage(
          wallet,
          plainTextPayload,
          sourcePrivateKey,
          destinationPublicKey,
          stampAmount,
        ),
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

      let reviewedPayment: { fee: number; txids: string[] } | undefined
      const messageSet = new MessageSet()
      messageSet.addMessages(message)
      const destinationAddress = destinationPublicKey
        .toAddress(networkName)
        .toCashAddress()
      const outgoingHistory = (digest: string): ReceivedMessageWrapper => {
        const sentTime = Date.now()
        return {
          ...(networkName === 'testnet' &&
            reviewedPayment &&
            transactions.length === 1 &&
            stampAmount === 546 &&
            items.some(item => item.type === 'text') &&
            items.every(
              item => item.type === 'text' || item.type === 'reply',
            ) && {
              reviewedEnvelope: Buffer.from(
                messageSet.serializeBinary(),
              ).toString('hex'),
            }),
          outbound: true,
          senderAddress,
          copartyAddress: address,
          copartyPubKey: destinationPublicKey,
          index: digest,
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
      }
      if (reviewPayment && transactions.length) {
        const feeSats = transactions.reduce(
          (fee, tx) => fee + tx.inputAmount - tx.outputAmount,
          0,
        )
        const stampSats = outpoints
          .filter(o => o.type === 'stamp')
          .reduce((sum, o) => sum + o.satoshis, 0)
        assert(
          Number.isSafeInteger(feeSats) &&
            feeSats >= 0 &&
            Number.isSafeInteger(stampSats),
        )
        reviewedPayment = {
          fee: feeSats,
          txids: transactions.map(tx => tx.txid),
        }
        const reviewCode =
          previewOnly && stampSats === 546 && reviewedPayment.txids.length === 1
            ? offlineReviewCode(
                reviewedPayment.txids[0],
                feeSats,
                Buffer.from(messageSet.serializeBinary()).toString('hex'),
                sourcePrivateKey,
              )
            : undefined
        assertOwner()
        const approved = await reviewPayment({
          recipient: address,
          stampSats,
          feeSats,
          transactionIds: [...reviewedPayment.txids],
          canExport: Boolean(
            paymentJournal && reviewCode && reviewCode.length <= 2000,
          ),
        })
        assertOwner()
        if (
          approved === 'export' &&
          previewOnly &&
          paymentJournal &&
          reviewCode &&
          reviewCode.length <= 2000
        ) {
          await checkMounted()
          const spentOutpointIds = stagedUtxos.map(utxo => calcUtxoId(utxo))
          const exported = {
            ...outgoingHistory(payloadDigestHex),
            copartyPubKey: destinationPublicKey.toBuffer().toString('hex'),
            spentOutpointIds,
          }
          wallet.protectExportedInputs(stagedUtxos)
          await paymentJournal.prepare({
            destination: destinationAddress,
            envelope: Buffer.from(messageSet.serializeBinary()).toString('hex'),
            transactions: transactions.map(tx => tx.toString()),
            txids: [...reviewedPayment.txids],
            history: JSON.parse(JSON.stringify(exported)),
            reservationVersion: 1,
            offlineFeeSats: feeSats,
          })
          assertOwner()
          this.schedulePaidSendRecovery()
          return {
            status: 'exported',
            code: reviewCode,
            txid: reviewedPayment.txids[0],
          }
        }
        if (approved !== true) return { status: 'canceled' }
      }
      if (previewOnly) return { status: 'canceled' }

      // Report the send to the initiating context.
      assertOwner()
      this.events.emit('messageSending', {
        address,
        senderAddress,
        index: payloadDigestHex,
        items,
        outpoints,
        previousHash,
        transactions,
      })

      assertOwner()
      assert(chronikClient, 'Unable to get chronikClient')
      // Ensure all outpoints are on-chain before trying to send message. Don't
      // want to burn other transactions if our state is out of sync with the
      // blockchain.
      const checks = await wallet.checkAndFixUtxos(stagedUtxos)
      assertOwner()
      if (!checks.every(c => c)) {
        throw new Error('Invalid UTXOs found while trying to broadcast message')
      }
      if (reviewedPayment) {
        await checkReviewedFee(
          chronikClient,
          transactions,
          networkName,
          reviewedPayment.fee,
          assertOwner,
        )
        assertOwner()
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
        )
        throw err
      }

      const signedTransactions = transactions.map(transaction => {
        assert(
          transaction.isFullySigned(),
          'Message payment is not fully signed',
        )
        return transaction.toString()
      })
      assertOwner()
      const txids = transactions.map(transaction => transaction.txid)
      if (reviewedPayment) {
        const reviewedIds = reviewedPayment.txids
        assert(
          signedTransactions.length === reviewedIds.length &&
            signedTransactions.every(
              (hex, i) => new Transaction(hex).txid === reviewedIds[i],
            ),
          'The reviewed payment has changed',
        )
      }
      const journal = txids.length ? paymentJournal : undefined
      let paidSendId: string | undefined
      const submit = async (serialized: string[]) => {
        assertOwner()
        if (journal) {
          assert(
            paidSendId &&
              stagedUtxos.every(
                output =>
                  output.frozen === true &&
                  output.paidSendReservation === paidSendId &&
                  wallet.storage.getById(calcUtxoId(output)) === output,
              ),
            'Paid-send input reservation changed',
          )
        }
        submissionAttempted = true
        const result = await chronikClient.broadcastTxs(serialized)
        if (
          !Array.isArray(result?.txids) ||
          result.txids.length !== txids.length ||
          !txids.every(txid => result.txids.includes(txid)) ||
          new Set(result.txids).size !== txids.length
        ) {
          throw new Error(
            'Transaction submission response could not be verified',
          )
        }
        stampBroadcasted = true
        return result.txids
      }
      const deliver = async (destination: string, envelope: MessageSet) => {
        deliveryAttempted = true
        await this.pushMessagesWithRetry(destination, envelope, 3, assertOwner)
        deliveryKnown = true
      }
      const saveHistory = async (
        persistedOutgoingMessage: ReceivedMessageWrapper,
      ) => {
        assertOwner()
        if (journal)
          await messageStore.saveMessage(persistedOutgoingMessage, {
            sync: true,
          })
        else await messageStore.saveMessage(persistedOutgoingMessage)
      }
      let acceptedTxids = txids
      if (!journal) {
        if (reviewPayment && stagedUtxos.length) {
          const storage = wallet.storage
          const ids = stagedUtxos.map(calcUtxoId)
          assert(
            stagedUtxos.every(
              (utxo, i) => !utxo.frozen && storage.getById(ids[i]) === utxo,
            ),
            'Reviewed inputs are no longer available',
          )
          const frozen: string[] = []
          try {
            for (const id of ids) {
              storage.freezeById(id)
              frozen.push(id)
            }
          } catch (error) {
            for (const id of frozen) storage.unfreezeById(id)
            throw error
          }
        }
        acceptedTxids = await submit(signedTransactions)
        await deliver(destinationAddress, messageSet)
        assertOwner()
      }

      const persistedOutgoingMessage = outgoingHistory(payloadDigestHex)
      assertOwner()
      let historySaved = true
      if (journal) {
        const storage = wallet.storage
        const reserveInputs = storage.reservePaidSendInputs?.bind(storage)
        assert(
          storage.deleteByIdWithReceipt && reserveInputs,
          'Wallet store does not support paid-send recovery',
        )
        const history: PaidSendHistory = {
          ...persistedOutgoingMessage,
          copartyPubKey: destinationPublicKey.toBuffer().toString('hex'),
          spentOutpointIds: stagedUtxos.map(utxo => calcUtxoId(utxo)),
        }
        const prepared: PreparedPaidSend = {
          destination: destinationAddress,
          envelope: Buffer.from(messageSet.serializeBinary()).toString('hex'),
          transactions: signedTransactions,
          txids,
          history: JSON.parse(JSON.stringify(history)) as PaidSendHistory,
          reservationVersion: 1,
        }
        const effects: PaidSendEffects = {
          assertOwner,
          reserveInputs: operation => {
            paidSendId = operation
            return reserveInputs(operation, stagedUtxos, isCurrent)
          },
          submit,
          lookupAccepted: ids =>
            this.lookupPaidSendTransactions(wallet, ids, assertOwner),
          deliver: (destination, envelope) =>
            deliver(destination, this.decodePaidSendEnvelope(envelope)),
          materializeHistory: saved => {
            deliveryKnown = true
            return this.materializePaidSendHistory(
              saved,
              senderAddress,
              networkName,
              wallet,
              assertOwner,
              saveHistory,
            )
          },
        }
        const result = journal.prepareAndRun
          ? await journal.prepareAndRun(prepared, effects)
          : await journal.run(await journal.prepare(prepared), effects)
        if (result !== 'complete') {
          submissionAttempted = result === 'submission-unknown'
          throw new Error('Message payment requires reconciliation')
        }
      } else {
        try {
          await saveHistory(persistedOutgoingMessage)
        } catch {
          historySaved = false
          console.error('Unable to persist outbound message locally')
        }
      }
      assertOwner()
      outcomeReported = true

      const outgoing = {
        address,
        senderAddress,
        index: payloadDigestHex,
        items,
        outpoints,
        transactions,
      }
      if (historySaved) {
        this.events.emit('messageSent', outgoing)
      } else {
        this.events.emit('messageSendError', {
          ...outgoing,
          historyPending: true,
        })
      }
      assertOwner()
      if (!journal) {
        await Promise.all(
          stagedUtxos.map(utxo => wallet.deleteUtxo(calcUtxoId(utxo))),
        )
      }
      return {
        status: historySaved ? 'confirmed' : 'history-pending',
        txids: acceptedTxids,
      }
    } catch (error) {
      if (!isCurrent()) {
        console.error('Finney send stopped after an owner change')
        return { status: 'owner-changed' }
      }
      console.error('Finney message send failed')
      if (offlineFeeFunding !== undefined) {
        const cause =
          error && typeof error === 'object' && 'err' in error
            ? (error as { err: unknown }).err
            : error
        return {
          status: 'send-failed-before-payment',
          reason:
            cause instanceof InsufficientFundsError
              ? 'insufficient-funds'
              : 'preparation',
        }
      }
      if (outcomeReported) return { status: 'history-pending' }
      if (deliveryAttempted && !deliveryKnown) {
        console.error(
          'Message delivery needs reconciliation. No replacement stamp was created.',
        )
      }
      this.events.emit('messageSendError', {
        address,
        senderAddress,
        index: payloadDigestHex,
        items,
        outpoints,
        transactions,
        ...(deliveryKnown
          ? { historyPending: true }
          : stampBroadcasted || deliveryAttempted
          ? { deliveryPending: true }
          : { submissionUnknown: submissionAttempted }),
      })
      if (
        this.getPaidSendJournal &&
        (submissionAttempted || stampBroadcasted || deliveryAttempted)
      ) {
        // Reconcile the existing journal entry. Recovery cannot submit a payment.
        this.relaySocketSession?.setPaymentPending(true)
      }
      if (deliveryKnown) return { status: 'history-pending' }
      if (stampBroadcasted || deliveryAttempted) {
        return { status: 'delivery-pending' }
      }
      if (submissionAttempted) return { status: 'submission-unknown' }
      const cause =
        error && typeof error === 'object' && 'err' in error
          ? (error as { err: unknown }).err
          : error
      if (cause instanceof InsufficientFundsError) {
        return {
          status: 'send-failed-before-payment',
          reason: 'insufficient-funds',
        }
      }
      return payloadDigestHex
        ? { status: 'send-failed-before-payment' }
        : { status: 'send-failed-before-payment', reason: 'preparation' }
    }
  }

  // Stub for original API
  // TODO: Fix clients to not use these APIs at all
  async sendMessage({
    address,
    text,
    replyDigest,
    stampAmount,
    reviewPayment,
    offlineFeeFunding,
  }: {
    address: string
    text: string
    replyDigest?: string
    stampAmount: number
    reviewPayment?: MessageSendRequest['reviewPayment']
    offlineFeeFunding?: string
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
    return this.sendWithOutcome({
      address,
      items,
      stampAmount,
      reviewPayment,
      offlineFeeFunding,
    })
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
      url,
      isCurrent,
    }
  }

  private async receiveAndSaveMessage(
    rawMessage: Message,
    context = this.captureReceiptContext(),
    onStoredServerTime?: (serverTime: number) => void,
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
      const completed = sameContext
        ? await receiving.result
        : await receiving.result.then(
            () => null,
            () => null,
          )
      if (!isCurrent()) return null
      if (completed && receiving.isCurrent() && completed.finalized) {
        if (
          completed.storedServerTime !== undefined &&
          isRelayServerTime(parsedMessage.receivedTime)
        ) {
          onStoredServerTime?.(parsedMessage.receivedTime)
        }
        return null
      }
      receiving = this.receivingMessages.get(digest)
    }

    const result = Promise.resolve().then(async (): Promise<ReceiptResult> => {
      let storedServerTime: number | undefined
      const prepared = await this.receiveParsedMessage(
        parsedMessage,
        receivedTime,
        context,
        'save-bound',
        time => {
          storedServerTime = time
        },
      )
      if (!prepared || !isCurrent()) {
        return { finalized: null, storedServerTime }
      }
      const { finalizedMessage, receivedStampPositions } = prepared
      await messageStore.saveMessage(
        receivedStampPositions.length > 0
          ? { ...finalizedMessage, receivedStampPositions }
          : finalizedMessage,
        { advanceCursor: false },
      )
      if (!isCurrent()) return { finalized: null }
      return {
        finalized: finalizedMessage,
        storedServerTime: finalizedMessage.outbound
          ? undefined
          : finalizedMessage.message.serverTime,
      }
    })
    const operation = { isCurrent, result }
    this.receivingMessages.set(digest, operation)
    try {
      const completed = await result
      if (!isCurrent()) return null
      if (completed.storedServerTime !== undefined) {
        onStoredServerTime?.(completed.storedServerTime)
      }
      return completed.finalized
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

  private async hasPairedIncomingReceipt(
    context: ReceiptContext,
    owner: string,
    sender: string,
    txid: string,
    message: ParsedMessage,
  ) {
    if (
      typeof window === 'undefined' ||
      window.offlineReceiptOwner !== owner ||
      context.networkName !== 'testnet' ||
      !isLocalDevelopmentUrl(context.url) ||
      new URL(context.url).origin !== new URL(defaultRelayUrl).origin ||
      !LOCAL_DEVELOPMENT_TOKEN
    )
      return false
    const response = await fetch(
      new URL('/paired-incoming/' + owner + '/' + txid, context.url),
      {
        headers: { Authorization: LOCAL_DEVELOPMENT_TOKEN },
        redirect: 'error',
        cache: 'no-store',
      },
    )
    if (response.status === 404) return false
    assert(response.ok, 'Unable to read the paired host receipt')
    const receipt = await response.json()
    assert(
      receipt.network === 'ectest' &&
        receipt.recipient === owner &&
        receipt.sender === sender &&
        receipt.txid === txid &&
        receipt.payloadDigest ===
          Buffer.from(message.payloadDigest).toString('hex') &&
        receipt.stampSha256 ===
          crypto.Hash.sha256(
            Buffer.from(message.stamp.serializeBinary()),
          ).toString('hex') &&
        Number.isSafeInteger(receipt.height) &&
        receipt.height > 0,
      'Paired host receipt differs from the received message',
    )
    return true
  }

  private async receiveParsedMessage(
    preParsedMessage: ParsedMessage,
    receivedTime: number,
    context: ReceiptContext,
    mode: 'save-bound' | 'direct' = 'direct',
    onStoredServerTime?: (serverTime: number) => void,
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
        if (
          !outbound &&
          message.outbound === false &&
          message.message?.outbound === false &&
          message.message.destinationAddress === myAddress
        ) {
          onStoredServerTime?.(serverTime)
        }
        // TODO: We really should handle unfreezing UTXOs here via a callback in the future.
        return null
      }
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
    // A paired host can attest that it observed this payment in a block.
    // Only a live UTXO check may add its outputs to the spendable balance.
    const hostConfirmed =
      !outbound &&
      stampOutpoints.length === 1 &&
      walletUtxos.length > 0 &&
      walletUtxos.every(output => output.type === 'stamp') &&
      (await this.hasPairedIncomingReceipt(
        context,
        myAddress,
        senderAddress,
        walletUtxos[0].txId,
        parsedMessage,
      ))
    if (!isCurrent()) return null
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
        if (hostConfirmed) continue
        const validated = await this.validateReceivedOutput(
          walletUtxo,
          wallet,
          mode === 'save-bound' ? isCurrent : undefined,
        )
        if (!validated || !isCurrent()) {
          return null
        }
        validatedUtxos.push(validated)
      }
    }

    const finalizeMessage = (): ReceivedMessageWrapper => {
      const valuedUtxos =
        outbound || hostConfirmed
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
        status: hostConfirmed
          ? 'host-confirmed'
          : outbound ||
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
    return this.refreshMailbox(this.captureReceiptContext())
  }

  private async refreshMailbox(context: ReceiptContext) {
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
    const scope = paidSendOwnerId(
      myAddressStr,
      context.networkName,
      context.url,
    )
    // An older unscoped cursor cannot prove how far this mailbox was read.
    // Native stores start missing scopes at zero and deduplicate existing rows.
    const messageTime = (value?: number) =>
      messageStore.scopedMessageTime?.(scope, isCurrent, value) ??
      messageStore.mostRecentMessageTime(value)
    const lastReceived = await messageTime()
    assertCurrent()
    const messagePage = await this.getMessages(myAddressStr, lastReceived)
    assertCurrent()
    assert(messagePage, 'no messagePage available?')
    const messageList = messagePage.getMessagesList()
    console.log('processing messages')
    const finalizedMessages: ReceivedMessageWrapper[] = []
    let batchFailed = false
    let checkpoint = lastReceived
    try {
      await pAll(
        messageList.map((message, index) => ({ message, index })),
        async ({ message, index }) => {
          const finalized = await this.receiveAndSaveMessage(
            message,
            context,
            serverTime => {
              checkpoint = Math.max(checkpoint, serverTime)
            },
          )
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
    // Receipt rows may survive a failed or interrupted page. Move the retrieval
    // cursor only after the entire page completes, including committed duplicates.
    if (batchFailed) throw new IncompleteRelayRefreshError()
    if (checkpoint > lastReceived) {
      await messageTime(checkpoint)
      assertCurrent()
    }
    // Sanity check after downloading in case relay server was ultimately out of sync with blockchain somehow.
    void wallet?.updateAllOutpoints().catch(() => {
      if (isCurrent()) {
        console.error(
          'Unable to reconcile wallet outpoints after relay refresh',
        )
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
    authorization: 'configured' | 'local-development' = 'configured',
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
      authorization,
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

    const messageIterator = await (messageStore.getKeyBoundIterator?.() ??
      messageStore.getIterator())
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
        assertCurrent()
        await this.deleteMessageWithOwner(index, assertCurrent)

        assertCurrent()
        messageDeleter({ address: copartyAddress, payloadDigest: index })
        assertCurrent()
      } catch {
        assertCurrent()
        console.error('Unable to delete relay message')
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
