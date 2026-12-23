import assert from 'assert'
import { crypto } from 'bitcore-lib-xec'
import type { Wallet } from 'src/cashweb/wallet'
import type {
  PaidSendOwner,
  PaidSendRecordsBridge,
  PaidSendWrite,
  RelayPaidSendJournal,
} from 'src/cashweb/relay/paid-send'
import {
  paidSendOwnerChallenge,
  paidSendOwnerId,
} from 'src/cashweb/relay/paid-send-owner.cjs'
import journalRuntime from '../../src-electron/paid-send-journal.cjs'

const sessions = new WeakMap<
  PaidSendRecordsBridge,
  ReturnType<typeof createSession>
>()
const bufferedCapabilityLifetime = 10 * 60_000
type DesktopPaidSendJournal = RelayPaidSendJournal & {
  walletInputs(): Promise<string[]>
}

function createSession(bridge: PaidSendRecordsBridge) {
  let pending: Promise<void> = Promise.resolve()
  let capability:
    | { owner: string; token: string; usableUntil: number }
    | undefined
  const journals = new WeakMap<Wallet, Map<string, DesktopPaidSendJournal>>()

  function open(
    owner: string,
    wallet: Wallet,
    network: string,
    relayUrl: string,
  ) {
    let walletJournals = journals.get(wallet)
    if (!walletJournals) {
      walletJournals = new Map()
      journals.set(wallet, walletJournals)
    }
    const existing = walletJournals.get(owner)
    if (existing) return existing
    const use = <T>(work: (token: string) => Promise<T>) => {
      const result = pending.then(async () => {
        const identity = wallet.identityPrivKey
        const address = wallet.myAddress?.toCashAddress()
        assert(
          identity &&
            address &&
            paidSendOwnerId(address, network, relayUrl) === owner,
          'Paid-send owner changed',
        )
        if (
          capability?.owner !== owner ||
          Date.now() >= capability.usableUntil
        ) {
          const descriptor: PaidSendOwner = { address, network, relayUrl }
          const challenge = await bridge.challenge(descriptor)
          assert(
            challenge.owner === owner && /^[0-9a-f]{64}$/.test(challenge.nonce),
            'Invalid paid-send owner challenge',
          )
          assert(
            wallet.identityPrivKey === identity,
            'Paid-send identity changed',
          )
          const signature = crypto.ECDSA.sign(
            paidSendOwnerChallenge(owner, challenge.nonce),
            identity,
          )
          const token = await bridge.authenticate({
            publicKey: identity.publicKey.toBuffer().toString('hex'),
            signature: signature.toString(),
          })
          capability = {
            owner,
            token,
            usableUntil: Date.now() + bufferedCapabilityLifetime,
          }
        }
        assert(
          wallet.identityPrivKey === identity &&
            wallet.myAddress?.toCashAddress() === address,
          'Paid-send owner changed',
        )
        return work(capability.token)
      })
      pending = result.then(
        () => undefined,
        () => undefined,
      )
      return result
    }
    const journal = Object.assign(
      new journalRuntime.PaidSendJournal(
        {
          get: (key: string) => use(token => bridge.read(token, key)),
          put: (key: string, value: unknown) =>
            use(token => bridge.write(token, [{ type: 'put', key, value }])),
          batch: (operations: PaidSendWrite[]) =>
            use(token => bridge.write(token, operations)),
        },
        owner,
      ),
      { walletInputs: () => use(token => bridge.walletInputs(token)) },
    )
    walletJournals.set(owner, journal)
    return journal
  }

  return { open }
}

export function desktopPaidSendJournal(
  bridge: PaidSendRecordsBridge,
  owner: string,
  wallet: Wallet,
  network: string,
  relayUrl: string,
) {
  let session = sessions.get(bridge)
  if (!session) {
    session = createSession(bridge)
    sessions.set(bridge, session)
  }
  return session.open(owner, wallet, network, relayUrl)
}

export async function restoreProtectedPaidSendInputs(
  bridge: PaidSendRecordsBridge,
  wallet: Wallet,
  network: string,
  relayUrl: string,
) {
  const identity = wallet.identityPrivKey
  const address = wallet.displayAddress
  wallet.setProtectedPaidSendInputs(null)
  if (!identity || !address) return
  const owner = paidSendOwnerId(address, network, relayUrl)
  const journal = desktopPaidSendJournal(
    bridge,
    owner,
    wallet,
    network,
    relayUrl,
  )
  const walletInputs = await journal.walletInputs()
  const relayInputs = await journal.pendingOutpointIds()
  if (
    wallet.identityPrivKey === identity &&
    wallet.displayAddress === address
  ) {
    wallet.setProtectedPaidSendInputs([...walletInputs, ...relayInputs])
  }
}
