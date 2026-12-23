/* eslint-env node */
// The desktop build, renderer, and local services must select the same network.
module.exports = function networkServices(
  testnet,
  localIndexer = false,
  localPort,
  mailboxPort,
) {
  if (localIndexer && !testnet)
    throw new Error('Local indexer requires a testnet build')
  const relayPort = Number(
    mailboxPort || localPort || (testnet ? 31347 : 31337),
  )
  if (
    mailboxPort &&
    (!testnet ||
      localIndexer ||
      localPort ||
      !/^[0-9]+$/.test(String(mailboxPort)) ||
      !Number.isSafeInteger(relayPort) ||
      relayPort < 1024 ||
      relayPort > 65534)
  )
    throw new Error('Invalid packaged testnet mailbox port')
  if (
    localPort &&
    (!localIndexer ||
      !/^[0-9]+$/.test(String(localPort)) ||
      !Number.isSafeInteger(relayPort) ||
      relayPort < 1024 ||
      relayPort > 65533)
  )
    throw new Error('Invalid simulated testnet port')
  const registryPort = relayPort + 1
  return {
    chronikUrl: localIndexer
      ? 'http://127.0.0.1:' + (relayPort + 2)
      : testnet
      ? 'https://chronik-testnet.fabien.cash'
      : 'https://chronik.e.cash',
    relayPort,
    registryPort,
    relayUrl: 'http://127.0.0.1:' + relayPort,
    registryUrl: 'http://127.0.0.1:' + registryPort,
  }
}
