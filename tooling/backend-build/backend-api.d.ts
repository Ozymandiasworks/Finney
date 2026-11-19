/**
 * Source-derived namespaces of the CommonJS backend library.
 * Match the loaded artifact to this source revision before using these types.
 * This interface supplies no runtime loader or validation.
 */
export interface BackendApi {
  wallet: typeof import('../../src/cashweb/wallet/index')
  relay: typeof import('../../src/cashweb/relay/index')
  messageStorage: typeof import('../../src/cashweb/relay/storage/level-storage')
  walletStorage: typeof import('../../src/cashweb/wallet/storage/level-storage')
  protocol: typeof import('../../src/cashweb/relay/relay_pb')
}
