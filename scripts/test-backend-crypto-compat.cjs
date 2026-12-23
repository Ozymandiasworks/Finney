'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const result = { fixture: 'backend-crypto-compat', status: 'FAIL', cases: [],
  scope: 'Synthetic offline API self-consistency only; no independent cryptographic/security/consensus acceptance' };
let phase = 'arguments';
function run(name, body) { phase = name; body(); result.cases.push({ name, status: 'PASS' }); }
try {
  const args = process.argv.slice(2);
  assert.ok(args.length === 4 && args[0] === '--bundle' && args[2] === '--sha256');
  const artifact = args[1];
  assert.ok(path.isAbsolute(artifact) && !artifact.includes('\0'));
  if (process.platform === 'win32') assert.ok(path.parse(artifact).root.length > 1);
  assert.match(args[3], /^[0-9a-fA-F]{64}$/);
  const stat = fs.lstatSync(artifact); assert.ok(stat.isFile() && stat.size > 0);
  const actualHash = crypto.createHash('sha256').update(fs.readFileSync(artifact)).digest('hex');
  assert.equal(actualHash, args[3].toLowerCase()); result.bundleSha256 = actualHash;
  phase = 'real-library-and-keyless-constructors';
  const backend = require(artifact);
  // Ordinary artifact-relative CommonJS resolution; no loader replacement.
  const bitcore = createRequire(artifact)('bitcore-lib-xec');
  assert.equal(bitcore.version, 'v8.25.31');
  const unopenedWalletPath = path.join(__dirname, '../unopened-crypto-wallet-fixture');
  const unopenedMessagePath = path.join(__dirname, '../unopened-crypto-message-fixture');
  assert.equal(fs.existsSync(unopenedWalletPath), false);
  assert.equal(fs.existsSync(unopenedMessagePath), false);
  const walletStore = new backend.walletStorage.LevelUtxoStore(unopenedWalletPath);
  const messageStore = new backend.messageStorage.LevelMessageStore(unopenedMessagePath);
  const wallet = new backend.wallet.Wallet(walletStore, {
    networkName: 'testnet', numAddresses: 0, numChangeAddresses: 0,
  });
  const relay = new backend.relay.RelayClient('https://finney.invalid', wallet, {
    networkName: 'testnet', messageStore, getPubKey: () => null,
  });
  assert.equal(wallet.xPrivKey, undefined);
  assert.equal(wallet.identityPrivKey, undefined);
  assert.equal(wallet.chronikClient, undefined);
  assert.equal(wallet.chronikWs, undefined);
  const payload = relay.payloadConstructor;
  // Disposable keys stay only in this child: never logged, attached to Wallet,
  // persisted, connected to a service or used with a funded outpoint.
  const sender = bitcore.PrivateKey.fromRandom('testnet');
  const recipient = bitcore.PrivateKey.fromRandom('testnet');
  let sharedKey; let receivedKey;
  run('xec-p2pkh-sign-verify', () => {
    const address = sender.toAddress();
    assert.ok(address.toString().startsWith('ectest:'));
    const transaction = new bitcore.Transaction()
      .from({
        txId: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
        outputIndex: 0, address: address.toString(),
        script: bitcore.Script.buildPublicKeyHashOut(address).toHex(), satoshis: 100000,
      })
      .to(recipient.toAddress(), 90000).fee(1000).sign(sender);
    const signatures = transaction.getSignatures(sender);
    assert.equal(transaction.isFullySigned(), true);
    assert.equal(signatures.length, 1);
    assert.equal(transaction.inputs[0].isValidSignature(transaction, signatures[0]), true);
  });
  run('shared-key-agreement', () => {
    const salt = crypto.randomBytes(32);
    sharedKey = payload.constructSharedKey(sender, recipient.toPublicKey(), salt);
    receivedKey = payload.constructSharedKey(recipient, sender.toPublicKey(), salt);
    assert.deepEqual(sharedKey, receivedKey);
  });
  run('aes-block-length-roundtrips', () => {
    for (const length of [0, 1, 15, 16, 17, 300, 4096]) {
      const plaintext = new Uint8Array(crypto.randomBytes(length));
      const ciphertext = payload.encrypt(sharedKey, plaintext);
      assert.ok(ciphertext.length > 0); assert.equal(ciphertext.length % 16, 0);
      assert.deepEqual(payload.decrypt(receivedKey, ciphertext), plaintext);
    }
  });
  run('stealth-key-agreement', () => {
    const pub = payload.constructStealthPublicKey(sender, recipient.toPublicKey());
    const priv = payload.constructStealthPrivateKey(sender.toPublicKey(), recipient);
    assert.deepEqual(pub.stealthPublicKey.toBuffer(), priv.stealthPrivateKey.toPublicKey().toBuffer());
  });
  const digest = crypto.randomBytes(32); let stampPublic;
  run('restored-stamp-key-agreement', () => {
    const restored = bitcore.PrivateKey.fromWIF(recipient.toWIF());
    stampPublic = payload.constructStampPublicKey(digest, recipient.toPublicKey());
    const stampPrivate = payload.constructStampPrivateKey(digest, restored);
    assert.deepEqual(stampPublic.toBuffer(), stampPrivate.toPublicKey().toBuffer());
    assert.deepEqual(
      payload.constructStampHDPublicKey(digest, recipient.toPublicKey()).toString(),
      payload.constructStampHDPrivateKey(digest, restored).hdPublicKey.toString(),
    );
  });
  run('payload-commitment-changes', () => {
    const changed = Buffer.from(digest); changed[0] ^= 1;
    assert.notDeepEqual(payload.constructPayloadHmac(sharedKey, digest),
      payload.constructPayloadHmac(sharedKey, changed));
    assert.notDeepEqual(stampPublic.toBuffer(),
      payload.constructStampPublicKey(changed, recipient.toPublicKey()).toBuffer());
  });
  assert.equal(result.cases.length, 6);
  assert.equal(fs.existsSync(unopenedWalletPath), false);
  assert.equal(fs.existsSync(unopenedMessagePath), false);
  assert.equal(wallet.xPrivKey, undefined); assert.equal(wallet.identityPrivKey, undefined);
  result.syntheticOnly = true; result.databaseOpened = false;
  result.networkMethodsCalled = false; result.status = 'PASS';
} catch (error) {
  result.failedAt = phase;
  result.errorName = error instanceof Error ? error.name : 'UnknownError';
  result.locations = error instanceof Error && error.stack
    ? error.stack.split('\n').filter(line => line.trim().startsWith('at ')).slice(0, 6) : [];
  process.exitCode = 1;
}
process.stdout.write(JSON.stringify(result) + '\n');
