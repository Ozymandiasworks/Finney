import P from 'bluebird'
import assert from 'assert'

import { calcUtxoId, parseLiveUtxoIds, selectUnspentUtxoIds } from './helpers'

import {
  Address,
  Script,
  Transaction,
  PrivateKey,
  HDPrivateKey,
  PublicKey,
} from 'bitcore-lib-xec'
import { UtxoStore } from './storage/storage'

import { Utxo } from '../types/utxo'
import { maxSnapshotBytes, reviewFunding } from '../../utils/testnet-funding'
import { ChronikClient, WsEndpoint, WsMsgClient } from 'chronik-client'

const standardUtxoSize = 34
const standardInputSize = 175 // A few extra bytes
const minimumNewInputAmount = 5120
const dustLimit = 546 // Standard eCash P2PKH dust threshold (5.46 XEC)
const minFeePerByte = 2
const maxFeePerByte = 3
// Don't build transactions larger than this
const maximumTransactionSize = 100000

// TODO: This function needs a test.
function shuffleArray(arr: unknown[]) {
  const swaps = [...arr.keys()]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * i)
    const temp = arr[i]
    const tempIndex = swaps[i]
    arr[i] = arr[j]
    swaps[i] = swaps[j]
    arr[j] = temp
    swaps[j] = tempIndex
  }
  return swaps
}

type PrivateKeyData = { privKey: PrivateKey }
type AddressData = { address: string; change: boolean } & PrivateKeyData
type AddressGenerator = (txnNumber: number) => (output: number) => PublicKey
type ChronikPollingOwner = {
  revoked: boolean
  isCurrent: () => boolean
}
type ListenerTransactionRun = {
  isCurrent: () => boolean
  enteredMutation: boolean
}
type WalletMutationOwner = {
  storage: UtxoStore
  isCurrent: () => boolean
  admitMutation: () => boolean
}
// UnspendOutpout.fromObject can work with this
type BuildableUtxo = Utxo & { script?: string }

class ObsoleteUtxoValidationError extends Error {
  constructor() {
    super('Wallet context changed during UTXO validation')
    this.name = 'ObsoleteUtxoValidationError'
  }
}

class ForwardingSubmissionUnknownError extends Error {
  constructor(readonly txid: string) {
    super('Forwarding transaction submission outcome is unknown')
    this.name = 'ForwardingSubmissionUnknownError'
  }
}

class ForwardingCleanupPendingError extends Error {
  constructor(readonly acceptedTxid: string) {
    super(
      'Forwarding transaction accepted. Local cleanup needs reconciliation.',
    )
    this.name = 'ForwardingCleanupPendingError'
  }
}

export class InsufficientFundsError extends RangeError {}

export class Wallet {
  storage: UtxoStore
  networkName: string
  numAddresses: number
  numChangeAddresses: number
  chronikClient: ChronikClient | undefined
  private restorationBinding = Symbol()
  private plannedTransactionInputs?: Set<string>
  private offlineFeeInputs?: Utxo[]
  private protectedPaidSendInputs?: ReadonlySet<string> | null
  chronikWs: WsEndpoint | undefined
  _xPrivKey: HDPrivateKey | undefined
  _identityPrivKey: PrivateKey | undefined
  walletKeys: PrivateKeyData[] = []
  changeKeys: PrivateKeyData[] = []
  addressDataByPkh: Map<string, AddressData> = new Map()
  txIdHandled: Set<string> = new Set()
  private listenerTransactions = new WeakMap<
    Set<string>,
    Map<string, ListenerTransactionRun>
  >()
  chronikPollingTimer: ReturnType<typeof setInterval> | undefined
  chronikPollingInFlight = false
  private pendingPollingRefreshes = 0
  private chronikPollingOwner: ChronikPollingOwner | undefined
  private chronikListenerInit: symbol | undefined
  private chronikListenerDispatch: symbol | undefined

  constructor(
    storage: UtxoStore,
    {
      networkName = 'livenet',
      numAddresses = 20,
      numChangeAddresses = 20,
    } = {},
  ) {
    this.storage = storage
    this.networkName = networkName
    this.numAddresses = numAddresses
    this.numChangeAddresses = numChangeAddresses
  }

  setChronik({
    chronikClient,
    chronikWs,
  }: {
    chronikClient: ChronikClient
    chronikWs: WsEndpoint
  }) {
    const clientChanged = this.chronikClient !== chronikClient
    if (clientChanged) {
      this.restorationBinding = Symbol()
    }
    if (clientChanged || this.chronikWs !== chronikWs) {
      const pollingOwner = this.chronikPollingOwner
      if (pollingOwner) {
        pollingOwner.revoked = true
      }
      this.chronikListenerInit = undefined
      this.chronikListenerDispatch = undefined
    }
    this.chronikClient = chronikClient
    this.chronikWs = chronikWs
  }

  setXPrivKey(xPrivKey: HDPrivateKey): Promise<void> {
    this.restorationBinding = Symbol()
    if (this.protectedPaidSendInputs !== undefined) {
      this.protectedPaidSendInputs = null
    }
    // TODO: we're just using the first key in the HD addresses for now
    // so that it'll be compatible (mostly) with other HD wallets.
    // We should do something to allow revocations in the future.
    const identityPrivKey = xPrivKey
      .deriveChild(44, true)
      .deriveChild(899, true)
      .deriveChild(0, true)
      .deriveChild(0)
      .deriveChild(0).privateKey

    this._xPrivKey = xPrivKey
    this._identityPrivKey = identityPrivKey

    return this.init()
  }

  async init() {
    console.log('initializing wallet')
    if (!this.xPrivKey) {
      return
    }
    const listenerInit = Symbol()
    this.chronikListenerInit = listenerInit
    const chronikWs = this.chronikWs
    const { isCurrent: isCurrentWallet } = this.captureOutpointLookup()
    const isCurrent = () =>
      this.chronikListenerInit === listenerInit &&
      this.chronikWs === chronikWs &&
      isCurrentWallet()
    this.txIdHandled = new Set()
    const t0 = Date.now()
    this.initAddresses()
    const initAddressTime = Date.now()
    await this.updateHDUTXOs(isCurrent)
    const updateUTXOTime = Date.now()
    if (!isCurrent()) {
      return
    }
    try {
      await this.startListenersOn(chronikWs, isCurrent)
      if (!isCurrent()) {
        return
      }
      this.stopChronikPollingFallback()
      // A deposit can land after its first HTTP snapshot and before the live
      // subscription is installed. Reconcile once with the listener in place.
      await this.updateHDUTXOs(isCurrent)
    } catch {
      if (!isCurrent()) {
        return
      }
      console.warn(
        'Chronik WebSocket unavailable; using HTTP UTXO polling fallback',
      )
      this.startChronikPollingFallback()
    }
    const startListenersTime = Date.now()
    console.log(`initAddresses UTXOs took ${initAddressTime - t0} ms`)
    console.log(`updateUTXOTime UTXOs took ${updateUTXOTime - t0} ms`)
    console.log(`startListenersTime UTXOs took ${startListenersTime - t0} ms`)
  }

  get xPrivKey() {
    return this._xPrivKey
  }

  get identityPrivKey() {
    return this._identityPrivKey
  }

  get stampRestorationBinding() {
    return this.restorationBinding
  }

  initAddresses() {
    const xPrivKey = this.xPrivKey
    assert(xPrivKey, 'xPrivKey undefined while calling wallet initialization')

    this.walletKeys = []
    this.changeKeys = []
    this.addressDataByPkh = new Map()
    for (let i = 0; i < this.numAddresses; i++) {
      const privKey = xPrivKey
        .deriveChild(44, true)
        .deriveChild(899, true)
        .deriveChild(0, true)
        .deriveChild(0)
        .deriveChild(i).privateKey
      this.walletKeys.push({ privKey })
      this.addAddressData({ privKey, change: false })
    }
    for (let j = 0; j < this.numChangeAddresses; j++) {
      const privKey = xPrivKey
        .deriveChild(44, true)
        .deriveChild(899, true)
        .deriveChild(0, true)
        .deriveChild(1)
        .deriveChild(j).privateKey
      this.changeKeys.push({ privKey })
      this.addAddressData({ privKey, change: true })
    }
  }

  addAddressData({
    privKey,
    change,
  }: {
    privKey: PrivateKey
    change: boolean
  }) {
    const address = privKey.toAddress(this.networkName)
    const pkh = address.hashBuffer.toString('hex')
    this.addressDataByPkh.set(pkh, {
      address: address.toCashAddress(),
      change,
      privKey,
    })
  }

  async refreshUTXOsByAddr({
    address,
    utxos,
  }: {
    address: string
    utxos: Utxo[]
  }) {
    const { storage, isCurrent } = this.captureOutpointLookup()
    const apply = this.prepareOrdinaryScriptRefresh(storage, address)
    await apply(utxos, isCurrent)
  }

  private prepareOrdinaryScriptRefresh(storage: UtxoStore, address: string) {
    assert(
      typeof storage.prepareOrdinaryScriptRefresh === 'function',
      'Wallet store does not support ordinary script refresh',
    )
    return storage.prepareOrdinaryScriptRefresh(address)
  }

  private captureOutpointLookup() {
    const storage = this.storage
    const chronikClient = this.chronikClient
    const binding = this.restorationBinding
    return {
      storage,
      chronikClient,
      isCurrent: () =>
        this.storage === storage &&
        this.chronikClient === chronikClient &&
        this.restorationBinding === binding,
    }
  }

  updateUTXOsFromTxid(txid: string) {
    return this.updateUTXOsFromTxidForOwner(txid)
  }

  private async updateUTXOsFromTxidForOwner(
    txid: string,
    isCurrentListener?: () => boolean,
  ) {
    // Chronik can send the same transaction for several subscribed addresses.
    if (isCurrentListener?.() === false) {
      return
    }
    const handled = this.txIdHandled
    let pending = this.listenerTransactions.get(handled)
    if (handled.has(txid)) {
      const previous = pending?.get(txid)
      if (
        !isCurrentListener ||
        !previous ||
        previous.enteredMutation ||
        previous.isCurrent()
      ) {
        return
      }
    }
    const {
      storage,
      chronikClient,
      isCurrent: isCurrentWallet,
    } = this.captureOutpointLookup()
    const addressDataByPkh = this.addressDataByPkh
    const isCurrent = () =>
      isCurrentWallet() &&
      this.txIdHandled === handled &&
      this.addressDataByPkh === addressDataByPkh &&
      isCurrentListener?.() !== false
    const claim = isCurrentListener
      ? { isCurrent, enteredMutation: false }
      : undefined
    if (claim) {
      if (!pending) {
        pending = new Map()
        this.listenerTransactions.set(handled, pending)
      }
      pending.set(txid, claim)
    }
    handled.add(txid)

    const isCurrentRun = () =>
      isCurrent() && (!claim || pending?.get(txid) === claim)
    const owner = claim && {
      storage,
      isCurrent: isCurrentRun,
      admitMutation: () => {
        if (!isCurrentRun()) {
          return false
        }
        claim.enteredMutation = true
        return true
      },
    }
    let completed = false
    try {
      assert(chronikClient, 'missing client in updateUTXOsFromTxid')
      const tx = await chronikClient.tx(txid)
      if (!isCurrentRun()) {
        return
      }
      // Add new outputs for subscribed addresses.
      for (const [outIdx, txOutput] of tx.outputs.entries()) {
        if (owner && !isCurrentRun()) {
          return
        }
        const script = Script.fromHex(txOutput.outputScript)
        if (!script.isPublicKeyHashOut()) {
          continue
        }
        const pkh = script.getPublicKeyHash().toString('hex')
        if (!addressDataByPkh.has(pkh)) {
          continue
        }
        const addressData = addressDataByPkh.get(pkh)
        assert(addressData, `missing addressData for pkh ${pkh}`)
        const utxo: Utxo = {
          txId: txid,
          outputIndex: outIdx,
          satoshis: Number(txOutput.sats),
          type: 'p2pkh',
          address: addressData.address,
          privKey: addressData.privKey,
        }
        if (owner) {
          this.putUtxoForOwner(utxo, owner)
        } else {
          this.putUtxo(utxo)
        }
        if (owner && !isCurrentRun()) {
          return
        }
      }

      if (owner && !isCurrentRun()) {
        return
      }
      // Delete spent inputs
      for (const txInput of tx.inputs) {
        if (owner && !isCurrentRun()) {
          return
        }
        if (!txInput.outputScript) {
          continue
        }
        const script = Script.fromHex(txInput.outputScript)
        if (!script.isPublicKeyHashOut()) {
          continue
        }
        const pkh = script.getPublicKeyHash().toString('hex')
        if (!addressDataByPkh.has(pkh)) {
          continue
        }
        const addressData = addressDataByPkh.get(pkh)
        assert(addressData, `missing addressData for pkh ${pkh}`)
        const utxo: Utxo = {
          txId: txInput.prevOut.txid,
          outputIndex: txInput.prevOut.outIdx,
          satoshis: Number(txInput.sats),
          type: 'p2pkh',
          address: addressData.address,
          privKey: addressData.privKey,
        }
        const utxoId = calcUtxoId(utxo)
        if (owner) {
          this.deleteUtxoForOwner(utxoId, owner)
        } else {
          this.deleteUtxo(utxoId)
        }
        if (owner && !isCurrentRun()) {
          return
        }
      }
      completed = !owner || isCurrentRun()
    } finally {
      const ownsClaim = claim && pending?.get(txid) === claim
      // Keep an admitted prefix bound to the original run after retirement.
      if (
        !completed &&
        (!claim || (ownsClaim && (!claim.enteredMutation || isCurrentRun())))
      ) {
        handled.delete(txid)
      }
      if (ownsClaim) {
        pending?.delete(txid)
      }
    }
  }

  async updateUTXOsFromPkh(pkh: string, isCurrentRefresh?: () => boolean) {
    if (isCurrentRefresh && !isCurrentRefresh()) {
      return
    }
    const { storage, chronikClient, isCurrent } = this.captureOutpointLookup()
    assert(chronikClient, 'missing client in updateUTXOsFromScriptHash')
    try {
      const addressData = this.addressDataByPkh.get(pkh)
      assert(addressData, `missing addressData for pkh ${pkh}`)
      const { address, privKey } = addressData
      const isAddressCurrent = () =>
        (!isCurrentRefresh || isCurrentRefresh()) &&
        isCurrent() &&
        this.addressDataByPkh.get(pkh) === addressData &&
        addressData.address === address &&
        addressData.privKey === privKey
      const apply = this.prepareOrdinaryScriptRefresh(storage, address)
      if (!isAddressCurrent()) {
        return
      }
      const chronikUtxos = await chronikClient.script('p2pkh', pkh).utxos()
      if (!isAddressCurrent()) {
        return
      }
      assert(Array.isArray(chronikUtxos.utxos), 'Invalid script UTXO response')
      const utxos: Utxo[] = chronikUtxos.utxos.map(utxo => {
        assert(typeof utxo.sats === 'bigint', 'Invalid script UTXO amount')
        return {
          txId: utxo.outpoint.txid,
          outputIndex: utxo.outpoint.outIdx,
          satoshis: Number(utxo.sats),
          type: 'p2pkh',
          address,
          privKey,
        }
      })
      await apply(utxos, isAddressCurrent)
    } catch {
      if (!isCurrentRefresh || (isCurrentRefresh() && isCurrent())) {
        console.error('Unable to refresh wallet script outputs')
      }
    }
  }

  async updateHDUTXOs(isCurrentRefresh?: () => boolean) {
    // Check HD Wallet
    await P.map(
      this.addressDataByPkh.keys(),
      pkh => this.updateUTXOsFromPkh(pkh, isCurrentRefresh),
      { concurrency: 5 },
    )
  }

  private stopChronikPollingFallback(owner = this.chronikPollingOwner) {
    if (this.chronikPollingOwner !== owner) {
      return
    }
    const timer = this.chronikPollingTimer
    this.chronikPollingOwner = undefined
    this.chronikPollingTimer = undefined
    if (timer !== undefined) {
      clearInterval(timer)
    }
  }

  startChronikPollingFallback(intervalMs = 15000) {
    if (this.chronikPollingOwner?.isCurrent()) {
      return
    }
    this.stopChronikPollingFallback()

    const { isCurrent: isCurrentWallet } = this.captureOutpointLookup()
    const chronikWs = this.chronikWs
    const owner: ChronikPollingOwner = {
      revoked: false,
      isCurrent: () =>
        this.chronikPollingOwner === owner &&
        !owner.revoked &&
        this.chronikWs === chronikWs &&
        isCurrentWallet(),
    }

    let inFlight = false
    const refresh = async () => {
      if (!owner.isCurrent()) {
        this.stopChronikPollingFallback(owner)
        return
      }
      if (inFlight) {
        return
      }
      inFlight = true
      this.pendingPollingRefreshes++
      this.chronikPollingInFlight = true
      try {
        await this.updateHDUTXOs(owner.isCurrent)
      } catch {
        if (owner.isCurrent()) {
          console.error('Chronik HTTP polling refresh failed')
        }
      } finally {
        inFlight = false
        this.pendingPollingRefreshes--
        this.chronikPollingInFlight = this.pendingPollingRefreshes > 0
      }
    }

    this.chronikPollingOwner = owner
    console.warn(`Chronik HTTP polling fallback active every ${intervalMs} ms`)
    void refresh()
    if (!owner.isCurrent()) {
      this.stopChronikPollingFallback(owner)
      return
    }
    try {
      this.chronikPollingTimer = setInterval(() => {
        void refresh()
      }, intervalMs)
    } catch (err) {
      this.stopChronikPollingFallback(owner)
      throw err
    }
  }

  startListeners(): Promise<void> {
    return this.startListenersOn(this.chronikWs)
  }

  private async startListenersOn(
    chronikWs: WsEndpoint | undefined,
    isCurrent?: () => boolean,
  ) {
    assert(chronikWs, 'missing WebSocket client in startListeners')

    const listenerDispatch = Symbol()
    const { isCurrent: isCurrentWallet } = this.captureOutpointLookup()
    const canUseListener = () =>
      this.chronikListenerDispatch === listenerDispatch &&
      this.chronikWs === chronikWs &&
      isCurrentWallet()
    this.chronikListenerDispatch = listenerDispatch
    chronikWs.onMessage = msg => {
      if (!canUseListener()) {
        return
      }
      return this.addressUpdatedForListener(msg, canUseListener)
    }

    // Current Chronik requires the websocket to be open before we register
    // script subscriptions. The endpoint automatically reconnects and restores
    // subscriptions after this initial connection.
    await chronikWs.waitForOpen()

    for (const key of [...this.walletKeys, ...this.changeKeys]) {
      if (!canUseListener() || isCurrent?.() === false) {
        return
      }
      chronikWs.subscribeToScript(
        'p2pkh',
        key.privKey.toAddress().hashBuffer.toString('hex'),
      )
    }
  }

  async updateAllOutpoints() {
    const { storage, chronikClient, isCurrent } = this.captureOutpointLookup()
    const candidates = [...storage.getUtxoMap().values()]
      .filter(utxo => !utxo.frozen)
      .map(utxo => ({ utxo, id: calcUtxoId(utxo), address: utxo.address }))
    try {
      const currentByAddress = await this.readLiveOutpointIds(
        candidates.map(({ address }) => address),
        chronikClient,
        isCurrent,
      )
      if (!currentByAddress) {
        return
      }
      for (const { utxo, id, address } of candidates) {
        if (!isCurrent()) {
          return
        }
        if (currentByAddress.get(address)?.has(id)) {
          continue
        }
        const current = storage.getById(id)
        if (
          current !== utxo ||
          current.frozen ||
          current.address !== address ||
          calcUtxoId(current) !== id
        ) {
          continue
        }
        if (!isCurrent()) {
          return
        }
        storage.deleteById(id)
      }
    } catch (err) {
      console.error('Unable to refresh wallet outpoints')
      throw err
    }
  }

  private async readLiveOutpointIds(
    addresses: string[],
    chronikClient: ChronikClient | undefined,
    isCurrent: () => boolean,
  ) {
    assert(chronikClient, 'missing client in checkAndFixUtxos')
    // Validate all address responses before mutating the wallet.
    const currentByAddress = new Map<string, Set<string>>()
    for (const address of new Set(addresses)) {
      if (!isCurrent()) {
        return undefined
      }
      const response = await chronikClient.address(address).utxos()
      currentByAddress.set(address, new Set(parseLiveUtxoIds(response)))
    }
    return currentByAddress
  }

  async checkAndFixUtxos(utxos: Utxo[], unfreeze = false): Promise<boolean[]> {
    const { storage, chronikClient, isCurrent } = this.captureOutpointLookup()
    const assertCurrent = () => {
      if (!isCurrent()) {
        throw new ObsoleteUtxoValidationError()
      }
    }
    const candidates = utxos.map(({ txId, outputIndex, address }) => {
      const id = calcUtxoId({ txId, outputIndex })
      const cached = storage.getById(id)
      return {
        id,
        address,
        txId,
        outputIndex,
        cached:
          cached &&
          cached.address === address &&
          cached.txId === txId &&
          cached.outputIndex === outputIndex
            ? cached
            : undefined,
      }
    })
    const currentByAddress = await this.readLiveOutpointIds(
      candidates.map(({ address }) => address),
      chronikClient,
      isCurrent,
    )
    if (!currentByAddress) {
      throw new ObsoleteUtxoValidationError()
    }
    assertCurrent()

    const results = candidates.map(
      ({ id, address, txId, outputIndex, cached }) => {
        const isUnspent = currentByAddress.get(address)?.has(id) === true
        if (isUnspent && !unfreeze) return true
        assertCurrent()
        if (
          !cached ||
          storage.getById(id) !== cached ||
          cached.address !== address ||
          cached.txId !== txId ||
          cached.outputIndex !== outputIndex
        ) {
          return isUnspent
        }
        assertCurrent()
        if (isUnspent) {
          this.unfreezeUtxo(id)
        } else {
          storage.deleteById(id)
        }
        return isUnspent
      },
    )
    assertCurrent()
    return results
  }

  async fixUtxos(utxos: Utxo[]) {
    // TODO: This needs some thought to ensure we do not delete outpoints that
    // are possibly just out of sync with the mempool.
    const utxoIds = utxos.map(calcUtxoId)
    try {
      const { storage, isCurrent } = this.captureOutpointLookup()
      // Unfreeze UTXO if confirmed to be unspent else delete
      // WARNING: This is not thread-safe, do not call when others hold the UTXO
      const storageUtxos = utxoIds.flatMap(utxoId => {
        const utxo = storage.getById(utxoId)
        if (utxo === undefined) {
          return []
        }
        return [utxo]
      })
      const outpoints = storageUtxos.map(({ txId, outputIndex, address }) => ({
        txId,
        outputIndex,
        address,
      }))
      const originalRows = new Map(
        outpoints.map(
          (outpoint, idx) =>
            [
              calcUtxoId(outpoint),
              { utxo: storageUtxos[idx], address: outpoint.address },
            ] as const,
        ),
      )
      if (!isCurrent()) {
        return
      }
      let utxosAreUnspent: boolean[]
      try {
        utxosAreUnspent = await this.checkAndFixUtxos(storageUtxos)
      } catch (err) {
        if (err instanceof ObsoleteUtxoValidationError) {
          return
        }
        throw err
      }
      if (!isCurrent()) {
        return
      }
      const unspentIds = selectUnspentUtxoIds(outpoints, utxosAreUnspent)
      for (const utxoId of unspentIds) {
        if (!isCurrent()) {
          return
        }
        const original = originalRows.get(utxoId)
        if (
          !original ||
          storage.getById(utxoId) !== original.utxo ||
          original.utxo.address !== original.address ||
          calcUtxoId(original.utxo) !== utxoId
        ) {
          continue
        }
        if (!isCurrent()) {
          return
        }
        this.unfreezeUtxo(utxoId)
      }
    } catch (err) {
      console.error('Unable to reconcile wallet outpoints')
      throw err
    }
  }

  addressUpdated(msg: WsMsgClient) {
    return this.addressUpdatedForListener(msg)
  }

  private async addressUpdatedForListener(
    msg: WsMsgClient,
    isCurrentListener?: () => boolean,
  ) {
    switch (msg.type) {
      case 'Tx':
        switch (msg.msgType) {
          case 'TX_ADDED_TO_MEMPOOL':
          case 'TX_CONFIRMED':
          case 'TX_FINALIZED':
            if (isCurrentListener) {
              await this.updateUTXOsFromTxidForOwner(
                msg.txid,
                isCurrentListener,
              )
            } else {
              await this.updateUTXOsFromTxid(msg.txid)
            }
            return
          case 'TX_REMOVED_FROM_MEMPOOL':
          case 'TX_INVALIDATED':
            // Refresh all watched scripts because the tx may no longer be a
            // valid source of wallet UTXOs.
            await this.updateHDUTXOs(isCurrentListener)
            return
          default:
            return
        }
      case 'Error':
        console.error('Chronik subscription reported an error')
        return
      case 'Block':
        return
    }
  }

  async forwardUTXOsToPubkey({
    utxos,
    pubkey,
    allowUnstoredUtxos = false,
    assertAuthorization,
  }: {
    utxos: Utxo[]
    pubkey: PublicKey
    allowUnstoredUtxos?: boolean
    assertAuthorization?: () => void
  }) {
    const { storage, chronikClient, isCurrent } = this.captureOutpointLookup()
    let transaction = new Transaction()

    const signingKeys = []
    let satoshis = 0

    const stagedUtxos = []
    const cleanupRows = new Map<string, Utxo | undefined>()
    const protectedInputs = this.paidSendInputs()
    for (const passedInUtxo of utxos) {
      const id = calcUtxoId(passedInUtxo)
      assert(
        !protectedInputs?.has(id.toLowerCase()),
        'Wallet outpoint is reserved for a paid send',
      )
      const storedOutpoint = storage.getById(id)
      const outpoint: BuildableUtxo | undefined = storedOutpoint
        ? { ...storedOutpoint }
        : allowUnstoredUtxos
        ? ({ ...passedInUtxo } as BuildableUtxo)
        : undefined
      if (!outpoint) {
        continue
      }
      assert(
        !outpoint.paidSendReservation,
        'Wallet outpoint is reserved for a paid send',
      )
      assert(
        calcUtxoId(outpoint) === id,
        'Wallet outpoint does not match its ID',
      )
      assert(
        !cleanupRows.has(id) || cleanupRows.get(id) === storedOutpoint,
        'Wallet outpoint changed during forwarding preparation',
      )
      cleanupRows.set(id, storedOutpoint)
      stagedUtxos.push(outpoint)
      outpoint.script = Script.buildPublicKeyHashOut(outpoint.address).toHex()
      signingKeys.push(outpoint.privKey)
      transaction = transaction.from([
        Transaction.UnspentOutput.fromObject(outpoint),
      ])
      satoshis += outpoint.satoshis
    }

    if (stagedUtxos.length === 0) {
      return { transaction: null, usedIDs: [] }
    }

    const deleteByIdWithReceipt = storage.deleteByIdWithReceipt
    assert(
      typeof deleteByIdWithReceipt === 'function',
      'Wallet store does not support forwarding cleanup receipts',
    )

    const standardUtxoSize = 35 // 1 extra byte because we don't want to underrun
    const txnSize = this._estimateSize(transaction) + standardUtxoSize
    const fees = txnSize * minFeePerByte

    transaction.addOutput(
      new Transaction.Output({
        satoshis: satoshis - fees,
        script: Script.buildPublicKeyHashOut(pubkey),
      }),
    )
    // Sign transaction
    transaction = transaction.sign(signingKeys)

    assert(
      transaction.isFullySigned(),
      'Forwarding transaction is not fully signed',
    )
    const txHex = transaction.toString()
    const txid = transaction.txid
    assert(
      typeof txid === 'string' &&
        txid.length === 64 &&
        /^[0-9a-f]{64}$/.test(txid),
      'Invalid signed forwarding transaction ID',
    )
    assert(chronikClient, 'missing client in forwardUTXOsToPubkey')
    assert(isCurrent(), 'Wallet context changed before forwarding submission')
    const assertSelectedRow = (id: string, expected: Utxo | undefined) => {
      assert(isCurrent())
      const current = storage.getById(id)
      assert(
        current === expected && (!current || calcUtxoId(current) === id),
        'Wallet outpoint changed during forwarding',
      )
      assert(
        !current?.paidSendReservation &&
          !this.paidSendInputs()?.has(id.toLowerCase()),
        'Wallet outpoint is reserved for a paid send',
      )
      assert(isCurrent())
    }
    for (const [id, expected] of cleanupRows) {
      assertSelectedRow(id, expected)
    }
    assertAuthorization?.()
    const canSubmit = () => {
      if (!isCurrent()) return false
      try {
        assertAuthorization?.()
        return true
      } catch {
        return false
      }
    }
    const claimInputs = storage.claimForwardingInputs?.bind(storage)
    const forwardingClaim = await claimInputs?.(
      [...cleanupRows.keys()],
      canSubmit,
      txid,
    )
    assert(
      !claimInputs || forwardingClaim,
      'Wallet outpoint has a pending spend',
    )
    try {
      for (const [id, expected] of cleanupRows) {
        assertSelectedRow(id, expected)
      }
      assert(
        !forwardingClaim || forwardingClaim.isCurrent(),
        'Wallet forwarding claim is no longer current',
      )
      assertAuthorization?.()
    } catch (error) {
      await forwardingClaim?.release()
      throw error
    }

    // An uncertain submission or incomplete cleanup keeps the local claim.
    try {
      const receipt: unknown = await chronikClient.broadcastTx(txHex)
      assert(
        receipt !== null &&
          typeof receipt === 'object' &&
          !Array.isArray(receipt) &&
          Object.getOwnPropertyDescriptor(receipt, 'txid')?.value === txid,
        'Unmatched forwarding receipt',
      )
    } catch {
      throw new ForwardingSubmissionUnknownError(txid)
    }

    const cleanupReceipts: Promise<boolean>[] = []
    let admissionFailed = false
    try {
      for (const [id, expected] of cleanupRows) {
        assertSelectedRow(id, expected)
      }
      for (const [id, expected] of cleanupRows) {
        assertSelectedRow(id, expected)
        const admission = deleteByIdWithReceipt.call(storage, id, {
          sync: true,
        })
        const settlement = admission?.settlement
        assert(settlement && typeof settlement.then === 'function')
        cleanupReceipts.push(
          Promise.resolve(settlement).then(
            () => true,
            () => false,
          ),
        )
        assert(admission.projectionFailed === false)
      }
      assert(isCurrent())
    } catch {
      admissionFailed = true
    }

    const settled = await Promise.all(cleanupReceipts)
    if (admissionFailed || settled.includes(false) || !isCurrent()) {
      throw new ForwardingCleanupPendingError(txid)
    }
    try {
      await forwardingClaim?.release()
    } catch {
      throw new ForwardingCleanupPendingError(txid)
    }
    return { transaction, usedUtxos: stagedUtxos }
  }

  // Bitcore estimate size is horribly broken. This slightly overestimates the transaction size
  // based on the fact that there are varints in several places. This also ensure we don't underrun
  // fees.
  _estimateSize(transaction: Transaction, additionalOutputs = 0) {
    const transactionOverHead = 4 + 9 + 9 + 4
    const maxScriptSize =
      32 /* txid */ +
      4 /* index */ +
      1 /* length */ +
      1 +
      /* push */ 73 /* signature */ +
      33 /* pubkey */ +
      4 /* sequence */
    return (
      transactionOverHead +
      (transaction.outputs.length + additionalOutputs) * 35 +
      transaction.inputs.length * maxScriptSize
    )
  }

  finalizeTransaction({
    transaction,
    signingKeys,
    shuffleChange = true,
    preserveStampChange = false,
  }: {
    transaction: Transaction
    signingKeys: PrivateKey[]
    shuffleChange?: boolean
    preserveStampChange?: boolean
  }) {
    // Add change outputs using our HD wallet.  We want multiple outputs following a
    // power distribution, so we don't have to combine lots of outputs at later times
    // in order to create specific amounts.
    const changeKeys = [...this.changeKeys]
    shuffleArray(changeKeys)
    const OOM = (amount: number) => Math.floor(Math.log2(amount))
    const amountOOM = OOM(transaction.outputs[0].satoshis)
    // Amount to skip
    // TODO: Still probably leaks some information about which outputs are non-change
    // NOTE: We are not using Bitcore to set change or estimate the transaction size. It's implementation is incorrect and gen
    let skipAmount = 0
    const sizeWithChange = () =>
      preserveStampChange
        ? this._estimateSize(transaction, 1)
        : this._estimateSize(transaction) + standardUtxoSize
    // Create change outputs randomly in decreasing orders of magnitude
    for (const changeKey of changeKeys) {
      const estimatedFutureSize = sizeWithChange()
      const delta =
        transaction.inputAmount - transaction.outputAmount - skipAmount
      if (delta < dustLimit + estimatedFutureSize * minFeePerByte) {
        // We can't make more outputs without going over the fee.
        break
      }

      const upperBound = delta - estimatedFutureSize * minFeePerByte
      const randomSplit = Math.random() * 0.2 + 0.4
      const changeOutputAmount =
        Math.ceil(randomSplit * (upperBound - skipAmount - dustLimit)) +
        skipAmount +
        dustLimit
      if (amountOOM === OOM(changeOutputAmount)) {
        skipAmount += changeOutputAmount
        console.log(
          'Skipping change output due to same OOM as recipient amount',
        )
        continue
      }
      skipAmount = 0

      // NOTE: This may generate a relatively large amount for the fee. We *could*
      // change the output amount to be equal to the (delta - estimatedSize * feePerByte)
      // however, we will sweep it into the first output instead to generate some noise
      // Create the output
      const output = new Transaction.Output({
        script: Script.buildPublicKeyHashOut(
          changeKey.privKey.toPublicKey(),
        ).toHex(),
        satoshis: changeOutputAmount,
      })
      transaction = transaction.addOutput(output)
    }

    if (transaction.outputs.length === 1) {
      // A skipped random split can still leave a spendable stamp change output.
      const delta = transaction.inputAmount - transaction.outputAmount
      const finalSize = sizeWithChange()
      const properFee = Math.ceil(finalSize * minFeePerByte)
      const changeOutputAmount = delta - properFee
      const minimumChange = preserveStampChange
        ? dustLimit
        : minimumNewInputAmount
      if (changeOutputAmount >= minimumChange) {
        const output = new Transaction.Output({
          script: Script.buildPublicKeyHashOut(
            changeKeys[0].privKey.toPublicKey(),
          ).toHex(),
          satoshis: changeOutputAmount,
        })
        transaction = transaction.addOutput(output)
      }
    } else if (transaction.outputs.length > 1) {
      // Sweep change into a randomly provided output.  Helps provide noise and obsfuscation

      // Shift any remainder to other outputs randomly
      // NOTE: we don't change the number of outputs here, but we also don't want to execute anythign if there are no outputs
      // Add any excess money back to the first (largest) change output before shuffling.
      // If there's no change output, we'll have to just eat the loss
      // Randomly pick a change output.
      const delta = transaction.inputAmount - transaction.outputAmount
      const outputIndex =
        Math.floor(Math.random() * (transaction.outputs.length - 1)) + 1
      const finalSize = this._estimateSize(transaction)
      const properFee = Math.ceil(finalSize * minFeePerByte)
      const amountToAdd = delta - properFee
      // Add a small amount to the current output
      transaction.outputs[outputIndex].satoshis += amountToAdd
      transaction._outputAmount += amountToAdd
    }
    const newIndex = shuffleChange
      ? shuffleArray(transaction.outputs).findIndex(v => v === 0)
      : 0
    // Sign transaction
    transaction = transaction.sign(signingKeys)
    // Return output location
    return newIndex
  }

  _buildTransactionSetForExplicitAmount({
    amount,
    desiredMinimumTransactions = 2,
    addressGenerator,
    utxos,
    transactionOffset = 0,
    preserveStampChange = false,
  }: {
    amount: number
    desiredMinimumTransactions?: number
    addressGenerator: AddressGenerator
    utxos: Utxo[]
    transactionOffset?: number
    preserveStampChange?: boolean
  }) {
    let amountLeft = amount
    const transactionBundle = []
    let transactionNumber = transactionOffset
    // We want to limit the section of utxos to be less than the amount divided
    // by desiredMinimumTransactions this will ensure that if transaction
    // building is working correctly, and we have the appropriate UTXOs we will
    // build more than 1 transaction.
    const maximumUsableUtxoSize = Math.max(
      Math.ceil(amount / desiredMinimumTransactions),
      minimumNewInputAmount,
    )

    while (amountLeft > 0) {
      const signingKeys = []
      const transaction = new Transaction()

      // Case 1: UTXO is bigger than amountLeft + fees.  Done.
      // Case 3: UTXO is bigger than amountLeft, but smaller than amountLeft + fees
      //    Need to decide how to fragment.  Can we fragment without making dust?
      //     If we would need to make dust, then don't use this UTXO (or, add another UTXO also)
      //     Split UTXO by sending some amount to a new address, and some to change.
      // Case 2: UTXO is smaller than amountLeft + fees.  Need to loop again
      let satoshis = 0
      const stagedUtxos = []
      while (true) {
        // We would ideally like to find a UTXO that is larger than the amount left, minus the amounts of all the other UTXOs we have added thus far to this transaction
        // additinoally we need to include the size of the output and the fees.
        const requisiteSize =
          Math.min(amountLeft, maximumUsableUtxoSize) -
          satoshis +
          (this._estimateSize(transaction) +
            1 * standardUtxoSize +
            standardInputSize) *
            maxFeePerByte
        if (utxos.length === 0) {
          throw new InsufficientFundsError(
            'out of utxos, unable to construct transaction set',
          )
        }
        const smallerUtxos = utxos.filter(a => a.satoshis < requisiteSize)
        // Use the biggest UTXO smaller than the amount we're trying to build,
        // or use the smallest UTXO if we don't have a "greatest lower bound" utxo
        const utxoToUse: BuildableUtxo =
          smallerUtxos.length !== 0
            ? smallerUtxos[smallerUtxos.length - 1]
            : utxos[0]
        const usedUtxoId = calcUtxoId(utxoToUse)
        // Remove UTXO from available set
        utxos.splice(
          utxos.findIndex(utxo => calcUtxoId(utxo) === usedUtxoId),
          1,
        )
        stagedUtxos.push(utxoToUse)
        const script = Script.buildPublicKeyHashOut(utxoToUse.address).toHex()
        transaction.from([
          Transaction.UnspentOutput.fromObject({ ...utxoToUse, script }),
        ])
        signingKeys.push(utxoToUse.privKey)
        const txnSize = this._estimateSize(transaction)
        satoshis += utxoToUse.satoshis
        // We can't generate a transaction at all yet
        if (
          satoshis <
          dustLimit + (txnSize + standardUtxoSize) * minFeePerByte
        ) {
          console.log("We can't generate a transaction at all yet")
          continue
        }

        const availableAmount =
          satoshis - (txnSize + standardUtxoSize) * minFeePerByte
        // If availableAmount is the minimum, there will be no change output
        // if amountLeft is the minimum, there will need to be change.  However, the delta may be less than the dust limit
        // in which case we may want to throw this iteration away.
        const amountToUse = Math.min(amountLeft, availableAmount)
        const availableForFeesAndChange = satoshis - amountToUse
        // We subtract out the fees require to generate both the recipients output, and the posibility of change
        const availableForChange =
          availableForFeesAndChange -
          (txnSize + standardUtxoSize) * minFeePerByte
        // We have a fairly large overage (more than double fees), but we don't have enough excess to create the output
        if (
          availableForChange > (txnSize + standardUtxoSize) * maxFeePerByte &&
          availableForChange < dustLimit + standardUtxoSize * minFeePerByte
        ) {
          console.log(
            "Too much overage to drop and can't generate a change output. Add another input",
          )
          // Try adding another UTXO so we can generate change
          continue
        }

        // We can't generate another transaction with the amount that would be left
        // try adding another UTXO to the inputs of this one.
        const overage = amountLeft - amountToUse
        if (overage > 0 && overage < minimumNewInputAmount) {
          console.log(
            "If we made this transaction, we wouldn't be able to make another. Add another UTXO here",
          )
          continue
        }

        break
      }
      const availableAmount =
        satoshis -
        (this._estimateSize(transaction) + standardUtxoSize) * minFeePerByte
      const address = addressGenerator(transactionNumber)(0)
      const amountToUse = Math.min(amountLeft, availableAmount)
      transaction.addOutput(
        new Transaction.Output({
          script: new Script(new Address(address)),
          satoshis: amountToUse,
        }),
      )

      // Wait until succeeding to update the transactionNumber
      transactionNumber += 1

      amountLeft -= amountToUse
      const outputIndex = this.finalizeTransaction({
        transaction,
        signingKeys,
        preserveStampChange,
      })
      // We can't make this transaction any bigger
      if (this._estimateSize(transaction) > maximumTransactionSize) {
        throw new RangeError(
          'Unable to build transaction due to overflow on transaction size',
        )
      }
      transactionBundle.push({
        transaction,
        vouts: [outputIndex],
        usedUtxos: stagedUtxos,
      })
    }
    return transactionBundle
  }

  offlineFeePlanner(
    inputs: Set<string>,
    funding: string,
    verifiedPairInputs: Utxo[] = [],
  ) {
    const address = this.myAddress?.toCashAddress()
    const privKey = this.identityPrivKey
    assert(this.networkName === 'testnet' && address && privKey)
    assert(typeof funding === 'string' && funding.length <= maxSnapshotBytes)
    const snapshot = JSON.parse(funding)
    reviewFunding(snapshot, address)
    const candidates: Utxo[] = snapshot.outputs.map(
      (coin: { txid: string; outIdx: number; sats: string }) => ({
        address,
        privKey,
        txId: coin.txid,
        outputIndex: coin.outIdx,
        satoshis: Number(coin.sats),
        type: 'p2pkh',
      }),
    )
    const binding = this.restorationBinding
    return <T>(construct: () => T) =>
      this.withPlannedTransactionInputs(inputs, () => {
        assert(this.restorationBinding === binding)
        this.offlineFeeInputs = [...candidates, ...verifiedPairInputs]
        try {
          return construct()
        } finally {
          this.offlineFeeInputs = undefined
        }
      })
  }

  withPlannedTransactionInputs<T>(inputs: Set<string>, construct: () => T): T {
    assert(
      !this.plannedTransactionInputs,
      'Transaction planning already active',
    )
    this.plannedTransactionInputs = inputs
    try {
      return construct()
    } finally {
      this.plannedTransactionInputs = undefined
    }
  }

  constructTransactionSet({
    addressGenerator,
    amount,
    isStamp = false,
  }: {
    addressGenerator: AddressGenerator
    amount: number
    isStamp?: boolean
  }) {
    const plannedInputs = this.plannedTransactionInputs
    // Don't use frozen utxos.
    const utxos = this.spendableUtxos(plannedInputs)
    utxos.sort((a, b) => a.satoshis - b.satoshis)
    // Coin selection
    const transactionBundle = []

    transactionBundle.push(
      ...this._buildTransactionSetForExplicitAmount({
        amount,
        addressGenerator,
        utxos,
        transactionOffset: transactionBundle.length,
        preserveStampChange: isStamp && this.networkName === 'testnet',
      }),
    )
    for (const transaction of transactionBundle) {
      for (const utxo of transaction.usedUtxos) {
        if (plannedInputs) plannedInputs.add(calcUtxoId(utxo).toLowerCase())
        else this.freezeUtxo(utxo)
      }
    }
    return transactionBundle
  }

  constructTransaction({
    outputs,
  }: {
    outputs: Utxo[] | Transaction.Output[]
  }) {
    const plannedInputs = this.plannedTransactionInputs
    let transaction = new Transaction()

    // Add outputs
    for (const i in outputs) {
      const output = new Transaction.Output(outputs[i])
      transaction = transaction.addOutput(output)
    }

    // Coin selection
    const signingKeys = []

    const amountRequired = transaction.outputAmount
    const sortedUtxos: BuildableUtxo[] = this.spendableUtxos(
      plannedInputs,
    ).sort((utxoA, utxoB) => utxoB.satoshis - utxoA.satoshis)

    const biggerUtxos = sortedUtxos.filter(
      a =>
        a.satoshis >=
        amountRequired +
          (this._estimateSize(transaction) +
            standardUtxoSize +
            standardInputSize) *
            minFeePerByte,
    )

    const utxoSetToUse =
      biggerUtxos.length !== 0
        ? [biggerUtxos[biggerUtxos.length - 1]]
        : sortedUtxos

    let satoshis = 0
    const usedUtxos = []
    for (const utxo of utxoSetToUse) {
      const txnSize = this._estimateSize(transaction)
      if (satoshis > amountRequired + txnSize * minFeePerByte) {
        break
      }
      usedUtxos.push(utxo)
      const script = Script.buildPublicKeyHashOut(utxo.address).toHex()
      // Grab private key
      signingKeys.push(utxo.privKey)
      transaction = transaction.from([
        Transaction.UnspentOutput.fromObject({ ...utxo, script }),
      ])
      satoshis += utxo.satoshis
    }

    if (satoshis < amountRequired) {
      throw new InsufficientFundsError('insufficient funds')
    }

    for (const utxo of usedUtxos) {
      const id = calcUtxoId(utxo)
      if (plannedInputs) plannedInputs.add(id.toLowerCase())
      else this.storage.freezeById(id)
    }

    // Add change outputs using our HD wallet.  We want multiple outputs following a
    // power distribution, so we don't have to combine lots of outputs at later times
    // in order to create specific amounts.

    // A good round number greater than the current dustLimit.
    // We may want to make it some computed value in the future.
    this.finalizeTransaction({ transaction, signingKeys, shuffleChange: false })
    return { transaction, usedUtxos }
  }

  get feePerByte() {
    return 2
  }

  get myAddress() {
    // TODO: This should be in the relay client, not the wallet...
    // TODO: Not just testnet
    return this.identityPrivKey?.toAddress(this.networkName)
  }

  get displayAddress() {
    // TODO: This should be in the relay client, not the wallet...
    // TODO: Not just testnet
    return this.identityPrivKey?.toAddress(this.networkName).toCashAddress()
  }

  freezeUtxo(utxo: Utxo) {
    // TODO: Nobody should be calling this outside of the wallet
    try {
      return this.storage.freezeById(calcUtxoId(utxo))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (err: any) {
      console.log('non-existant utxo being unfrozen')
    }
  }

  setProtectedPaidSendInputs(inputs: readonly string[] | null) {
    this.protectedPaidSendInputs =
      inputs && new Set(inputs.map(id => id.toLowerCase()))
  }

  private paidSendInputs() {
    assert(
      this.protectedPaidSendInputs !== null,
      'Protected wallet inputs are unavailable',
    )
    return this.protectedPaidSendInputs
  }

  protectExportedInputs(outputs: readonly Utxo[]) {
    const available = this.storage.getSpendableUtxos?.(outputs)
    const ids = outputs.map(output => calcUtxoId(output).toLowerCase())
    const protectedIds = this.paidSendInputs()
    assert(
      available?.length === outputs.length &&
        ids.every(id => !protectedIds?.has(id)),
      'Reviewed payment inputs are unavailable',
    )
    // Hold the inputs before yielding to storage. If its acknowledgement is
    // lost, reopening reloads the committed claims from the desktop journal.
    this.setProtectedPaidSendInputs([...(protectedIds ?? []), ...ids])
  }

  private spendableUtxos(excluded?: ReadonlySet<string>): Utxo[] {
    const protectedInputs = this.paidSendInputs()
    if (this.offlineFeeInputs) assert(this.storage.getSpendableUtxos)
    const spendable =
      this.storage.getSpendableUtxos?.(this.offlineFeeInputs) ??
      [...this.storage.getUtxoMap().values()].filter(utxo => !utxo.frozen)
    if (!excluded && !protectedInputs?.size) return spendable
    const seen = new Set(protectedInputs)
    for (const id of excluded ?? []) seen.add(id)
    return spendable.filter(utxo => {
      const id = calcUtxoId(utxo).toLowerCase()
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
  }

  unfreezeUtxo(id: string) {
    // TODO: Nobody should be calling this outside of the wallet
    try {
      return this.storage.unfreezeById(id)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (err: any) {
      console.log('non-existant utxo being unfrozen')
    }
  }

  putUtxo(utxo: Utxo) {
    return this.putUtxoForOwner(utxo)
  }

  private putUtxoForOwner(utxo: Utxo, owner?: WalletMutationOwner) {
    if (owner && !owner.isCurrent()) {
      return
    }
    assert(utxo.type !== undefined, 'putUtxo utxo wrong format')
    assert(utxo.privKey !== undefined, 'putUtxo utxo wrong format')
    assert(utxo.address !== undefined, 'putUtxo utxo wrong format')
    assert(utxo.satoshis !== undefined, 'putUtxo utxo wrong format')
    assert(utxo.txId !== undefined, 'putUtxo utxo wrong format')
    assert(utxo.outputIndex !== undefined, 'putUtxo utxo wrong format')
    // TODO: Nobody should be calling this outside of the wallet
    if (owner && !owner.admitMutation()) {
      return
    }
    return (owner?.storage ?? this.storage).put(utxo)
  }

  deleteUtxo(id: string) {
    this.deleteUtxoForOwner(id)
  }

  private deleteUtxoForOwner(id: string, owner?: WalletMutationOwner) {
    if (owner && !owner.isCurrent()) {
      return
    }
    if (owner && !owner.isCurrent()) {
      return
    }
    const existing = (owner?.storage ?? this.storage).getById(id)
    if (owner && !owner.isCurrent()) {
      return
    }
    if (!existing) {
      console.log('Wallet outpoint already absent')
    }
    // TODO: Nobody should be calling this outside of the wallet
    if (owner && !owner.admitMutation()) {
      return
    }
    const storage = owner?.storage ?? this.storage
    storage.deleteById(id)
  }

  // Warning, this should only be used during initial setup to ensure the
  // levelDB database has been cleared.
  // This needs to happen when the seed has potentially changed after
  // the UTXOs have been refreshed.
  clearUtxos() {
    this.restorationBinding = Symbol()
    return this.storage.clear()
  }
}
