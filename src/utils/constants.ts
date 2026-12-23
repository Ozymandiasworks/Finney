// eCash / Chronik
import networkServices from './network-services'

const testnet =
  typeof process !== 'undefined' && process.env.FINNEY_TESTNET_BUILD === '1'
const localIndexer =
  typeof process !== 'undefined' &&
  process.env.FINNEY_LOCAL_TEST_INDEXER === '1'
const services = networkServices(
  testnet,
  localIndexer,
  typeof process !== 'undefined'
    ? process.env.FINNEY_SIMULATED_PORT
    : undefined,
  typeof process !== 'undefined'
    ? process.env.FINNEY_PACKAGED_MAILBOX_PORT
    : undefined,
)
export const chronikServers = [{ url: services.chronikUrl }]

// Finney uses the native eCash CashAddr prefix for both API and display.
export const networkName = testnet ? 'testnet' : 'xec-livenet'
export const displayNetwork = networkName
export const xecUnit = testnet ? 'test XEC' : 'XEC'

export const STORE_SCHEMA_VERSION = 4

// XEC denomination: 1 XEC = 100 satoshis.
export const SATS_PER_XEC = 100
export const maxXecSatoshis = 21_000_000 * 100_000_000
export const XEC_DUST_SATS = 546 // 5.46 XEC

// Wallet constants
export const recomendedBalance = 10_000 // 100 XEC
export const nUtxoGoal = 10
export const defaultFeePerByte = 2

// Registry / relay defaults deliberately point to localhost until Finney's
// XEC-aware relay/keyserver is brought up. This prevents accidental use of the
// historical Stamp/Lotus infrastructure with real XEC funds.
export const registrys = [services.registryUrl]
export const defaultRelayUrl = services.relayUrl
export const relayUrlOptions = [defaultRelayUrl]
export const maxRelayMessageBytes = 8 * 1024 * 1024

// Recipient's minimum valid stamp. Keep the original recipient-spendable
// mechanism; default to one standard dust output (5.46 XEC).
export const defaultAcceptancePrice = XEC_DUST_SATS

// Avatar constants
export const defaultAvatars = [
  'bunny_cyborg.png',
  'croc_music.png',
  'kitty_standard.png',
  'panda_ninja.png',
  'dog_posh.png',
]

// Chat constants
export const defaultStampAmount = XEC_DUST_SATS
export const stampLowerLimit = XEC_DUST_SATS / SATS_PER_XEC // 5.46 XEC

// No legacy Lotus contacts are preloaded into a new Finney profile.
export const defaultContacts: { name: string; address: string }[] = []

// Contact defaults
export const defaultUpdateInterval = 1000 * 60 * 60

// Formatting constants
// TODO: Generate this
export const colorSalt = Buffer.from('finney-color-salt-v1')
