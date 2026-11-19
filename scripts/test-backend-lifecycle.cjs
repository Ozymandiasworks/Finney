'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const timestamp = 1234567890;
const owned = [];
const result = {
  fixture: 'backend-lifecycle', status: 'FAIL', expectedCases: 3, cases: [],
  closures: [], openCleanupUnconfirmed: [],
  limits: 'Keyless host storage composition only; no app, GUI, VM, custody, network isolation or crash-recovery acceptance.',
};
let phase = 'arguments';
let primaryError;

function errorRecord(error, seen = new Set(), depth = 0) {
  const record = {
    name: error instanceof Error ? error.name : typeof error,
    message: error instanceof Error ? error.message : String(error),
  };
  if (error === null || (typeof error !== 'object' && typeof error !== 'function')) {
    return record;
  }
  if (seen.has(error)) return { ...record, circular: true };
  if (depth >= 4) return { ...record, detailsTruncated: true };
  const nextSeen = new Set(seen);
  nextSeen.add(error);
  for (const key of ['cause', 'cleanupError', 'operationError',
    'outpointsCloseError', 'metadataCloseError']) {
    const descriptor = Object.getOwnPropertyDescriptor(error, key);
    if (descriptor && Object.hasOwn(descriptor, 'value') && descriptor.value !== undefined) {
      record[key] = errorRecord(descriptor.value, nextSeen, depth + 1);
    }
  }
  for (const key of ['operation', 'outpointsClosed', 'metadataClosed']) {
    const descriptor = Object.getOwnPropertyDescriptor(error, key);
    if (descriptor && (typeof descriptor.value === 'string' ||
      typeof descriptor.value === 'boolean')) record[key] = descriptor.value;
  }
  return record;
}

function observe(promise) {
  return Promise.resolve(promise).then(
    value => ({ status: 'fulfilled', value }),
    error => ({ status: 'rejected', error }),
  );
}

async function caseRun(name, body) {
  phase = name;
  const record = { name, status: 'FAIL' };
  result.cases.push(record);
  await body();
  record.status = 'PASS';
}

async function openStore(label, Store, location) {
  const record = {
    label, store: new Store(location), opened: false,
    closeRequested: false, closeOutcome: 'NOT_REQUESTED',
  };
  owned.push(record);
  try {
    await record.store.Open();
    record.opened = true;
    return record;
  } catch (error) {
    // Both supplied Open implementations attempt their own Close on failure.
    // Do not automatically retry that cleanup through another external Close.
    record.closeRequested = true;
    record.closeOutcome = 'SOURCE_OPEN_CLEANUP_UNCONFIRMED';
    result.openCleanupUnconfirmed.push({
      label, failure: errorRecord(error),
      cleanupFailure: error && error.cleanupError
        ? errorRecord(error.cleanupError) : null,
    });
    throw error;
  }
}

function closeStore(record) {
  assert.equal(record.closeRequested, false, 'A fixture close must be requested once.');
  record.closeRequested = true;
  let pending;
  try {
    // Invoke immediately: message Close closes admission before draining writes.
    pending = record.store.Close();
  } catch (error) {
    pending = Promise.reject(error);
  }
  return observe(pending).then(outcome => {
    record.closeOutcome = outcome.status === 'fulfilled' ? 'PASS' : 'FAIL';
    result.closures.push({
      label: record.label, status: record.closeOutcome,
      error: outcome.status === 'rejected' ? errorRecord(outcome.error) : null,
    });
    return outcome;
  });
}

async function closePair(message, wallet) {
  const outcomes = await Promise.all([closeStore(message), closeStore(wallet)]);
  const failed = outcomes.find(outcome => outcome.status === 'rejected');
  if (failed) throw failed.error;
}

async function main() {
  try {
    const args = process.argv.slice(2);
    assert.ok(args.length === 6 && args[0] === '--bundle' &&
      args[2] === '--sha256' && args[4] === '--fixture-root',
    'Expected --bundle <absolute file> --sha256 <64 hex> --fixture-root <absent absolute directory>');
    assert.equal(process.platform, 'win32');
    assert.equal(process.arch, 'x64');
    const artifact = args[1];
    const fixtureRoot = args[5];
    for (const item of [artifact, fixtureRoot]) {
      assert.ok(path.isAbsolute(item) && !item.includes('\0') &&
        path.parse(item).root.length > 1, 'Fully qualified paths are required.');
    }
    assert.match(args[3], /^[0-9a-fA-F]{64}$/);
    phase = 'artifact-and-directory';
    const info = fs.lstatSync(artifact);
    assert.ok(info.isFile() && !info.isSymbolicLink() && info.size > 0);
    const digest = createHash('sha256').update(fs.readFileSync(artifact)).digest('hex');
    assert.equal(digest, args[3].toLowerCase());
    result.bundleSha256 = digest;
    const relative = path.relative(path.dirname(artifact), fixtureRoot);
    assert.ok(path.isAbsolute(relative) || relative.startsWith('..' + path.sep),
      'The retained fixture directory must be outside the library directory.');
    const parent = fs.lstatSync(path.dirname(fixtureRoot));
    assert.ok(parent.isDirectory() && !parent.isSymbolicLink());
    // Exclusive, nonrecursive; never delete or reuse an earlier fixture.
    fs.mkdirSync(fixtureRoot);
    result.fixtureRoot = fixtureRoot;
    const messagePath = path.join(fixtureRoot, 'message-store');
    const walletPath = path.join(fixtureRoot, 'wallet-store');
    fs.mkdirSync(messagePath);
    fs.mkdirSync(walletPath);

    phase = 'real-library-import';
    const backend = require(artifact);
    const MessageStore = backend.messageStorage.LevelMessageStore;
    const WalletStore = backend.walletStorage.LevelUtxoStore;
    let message;
    let walletStore;

    await caseRun('keyless-open-and-construct', async () => {
      message = await openStore('message-first', MessageStore, messagePath);
      walletStore = await openStore('wallet-first', WalletStore, walletPath);
      await walletStore.store.loadData();
      const wallet = new backend.wallet.Wallet(walletStore.store, {
        networkName: 'testnet', numAddresses: 0, numChangeAddresses: 0,
      });
      const getPubKey = () => null;
      const relay = new backend.relay.RelayClient('https://finney.invalid', wallet, {
        networkName: 'testnet', messageStore: message.store, getPubKey,
      });
      assert.equal(wallet.storage, walletStore.store);
      assert.equal(wallet.networkName, 'testnet');
      assert.equal(wallet.xPrivKey, undefined);
      assert.equal(wallet.identityPrivKey, undefined);
      assert.equal(wallet.chronikClient, undefined);
      assert.equal(wallet.chronikWs, undefined);
      assert.equal(wallet.chronikPollingTimer, undefined);
      assert.equal(wallet.walletKeys.length, 0);
      assert.equal(wallet.changeKeys.length, 0);
      assert.equal(walletStore.store.getUtxoMap().size, 0);
      assert.equal(relay.wallet, wallet);
      assert.equal(relay.messageStore, message.store);
      assert.equal(relay.getPubKey, getPubKey);
      assert.equal(relay.url, 'https://finney.invalid');
      assert.equal(relay.networkName, 'testnet');
    });

    await caseRun('accepted-metadata-write-drains-before-close', async () => {
      const write = observe(message.store.mostRecentMessageTime(timestamp));
      // Request both closes without first awaiting the accepted metadata write.
      const messageClose = closeStore(message);
      const walletClose = closeStore(walletStore);
      const [written, closedMessage, closedWallet] =
        await Promise.all([write, messageClose, walletClose]);
      if (written.status === 'rejected') throw written.error;
      if (closedMessage.status === 'rejected') throw closedMessage.error;
      if (closedWallet.status === 'rejected') throw closedWallet.error;
      assert.equal(written.value, timestamp);
    });

    await caseRun('new-instances-reopen-retained-state', async () => {
      const reopenedMessage = await openStore('message-reopened', MessageStore, messagePath);
      const reopenedWallet = await openStore('wallet-reopened', WalletStore, walletPath);
      assert.notEqual(reopenedMessage.store, message.store);
      assert.notEqual(reopenedWallet.store, walletStore.store);
      await reopenedWallet.store.loadData();
      assert.equal(await reopenedMessage.store.mostRecentMessageTime(), timestamp);
      assert.equal(reopenedWallet.store.getUtxoMap().size, 0);
      await closePair(reopenedMessage, reopenedWallet);
    });
  } catch (error) {
    primaryError = { phase, ...errorRecord(error) };
  } finally {
    // Close only this fixture's still-owned instances, with no close retry.
    for (const record of owned) {
      if (record.opened && !record.closeRequested) await closeStore(record);
    }
  }

  result.primaryError = primaryError || null;
  result.completedCases = result.cases.filter(item => item.status === 'PASS').length;
  result.failedCases = result.cases.filter(item => item.status !== 'PASS').length;
  result.allOwnedClosuresConfirmed = owned.length === 4 &&
    owned.every(item => item.closeOutcome === 'PASS');
  result.explicitEffects = {
    disposableMetadataOnly: true, keysCreated: false, networkMethodsCalled: false,
    deletions: 0, retainedFiles: true, closeRetries: 0,
    scope: 'Fixture actions and local state checks, not an independent IO/network observer.',
  };
  if (!primaryError && result.completedCases === 3 && result.allOwnedClosuresConfirmed) {
    result.status = 'PASS';
  } else {
    process.exitCode = 1;
  }
  process.stdout.write(JSON.stringify(result) + '\n');
}

module.exports = { errorRecord };

if (require.main === module) {
main().catch(error => {
  process.stderr.write(JSON.stringify({
    fixture: 'backend-lifecycle', status: 'FAIL',
    phase: 'unexpected-fixture-failure', error: errorRecord(error),
  }) + '\n');
  process.exitCode = 1;
});
}
