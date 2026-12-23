'use strict';

// PROPOSAL_ONLY: run only in a future controller-admitted child.
// The controller owns dependencies, protected paths, environment admission,
// its 30-second owned-process limit and 5-second capture drain.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');

const result = {
  fixture: 'backend-stamp-spendability',
  status: 'FAIL',
  expectedBundleSha256: null,
  bundleSha256: null,
  syntheticOnly: true,
  cases: [
    { name: 'synthetic-stamp-funding-roundtrip', status: 'NOT_ATTEMPTED' },
    { name: 'recipient-signs-parsed-stamp-output', status: 'NOT_ATTEMPTED' },
    { name: 'wrong-bindings-do-not-sign', status: 'NOT_ATTEMPTED', bindings: [
      { name: 'wrong-digest', status: 'NOT_ATTEMPTED' },
      { name: 'wrong-recipient', status: 'NOT_ATTEMPTED' },
    ] },
  ],
  postconditions: {
    unopenedWalletPath: 'NOT_ATTEMPTED',
    unopenedMessagePath: 'NOT_ATTEMPTED',
    keylessWallet: 'NOT_ATTEMPTED',
  },
  failedPhase: null,
};
let phase = 'arguments';
let walletPath;
let messagePath;
let pathsAdmitted = false;
let wallet;

function assertAbsent(location) {
  try {
    fs.lstatSync(location);
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    throw error;
  }
  assert.fail('Reserved unopened constructor location already exists');
}

function assertKeyless() {
  assert.equal(wallet.xPrivKey, undefined);
  assert.equal(wallet.identityPrivKey, undefined);
  assert.equal(wallet.chronikClient, undefined);
  assert.equal(wallet.chronikWs, undefined);
  assert.equal(wallet.chronikPollingTimer, undefined);
  assert.equal(wallet.walletKeys.length, 0);
  assert.equal(wallet.changeKeys.length, 0);
}

function run(outcome, body) {
  phase = outcome.name;
  outcome.status = 'ATTEMPTED';
  try {
    body();
    outcome.status = 'PASS';
  } catch (error) {
    outcome.status = 'FAIL';
    throw error;
  }
}

function recordFailure(error) {
  if (result.failedPhase === null) {
    result.failedPhase = phase;
    // Fixed categories only: never emit exception text, stacks, or assertions'
    // actual/expected objects, which might contain keys or transaction bytes.
    result.errorKind = error instanceof assert.AssertionError
      ? 'ASSERTION_FAILURE' : 'OPERATION_FAILURE';
  }
  process.exitCode = 1;
}

function postcondition(name, body) {
  phase = 'postconditions.' + name;
  try {
    body();
    result.postconditions[name] = 'PASS';
  } catch (error) {
    result.postconditions[name] = 'FAIL';
    recordFailure(error);
  }
}

try {
  const args = process.argv.slice(2);
  assert.equal(args.length, 4);
  assert.equal(args[0], '--bundle');
  assert.equal(args[2], '--sha256');
  const artifact = args[1];
  assert.ok(path.isAbsolute(artifact) && !artifact.includes('\0'));
  if (process.platform === 'win32') {
    assert.ok(path.parse(artifact).root.length > 1);
  }
  assert.equal(path.basename(artifact), 'finney-backend.cjs');
  assert.match(args[3], /^[0-9a-fA-F]{64}$/);
  result.expectedBundleSha256 = args[3].toLowerCase();

  // Sequential observations, not atomic authentication or path-race protection.
  phase = 'admission.regular-file';
  const stat = fs.lstatSync(artifact);
  assert.ok(stat.isFile() && stat.size > 0);
  phase = 'admission.bundle-sha256';
  result.bundleSha256 = crypto.createHash('sha256')
    .update(fs.readFileSync(artifact)).digest('hex');
  assert.equal(result.bundleSha256, result.expectedBundleSha256);

  phase = 'load.backend';
  const backend = require(artifact);
  phase = 'load.artifact-relative-bitcore';
  const bitcore = createRequire(artifact)('bitcore-lib-xec');
  assert.equal(bitcore.version, 'v8.25.31');

  // These reserved locations must be task-owned and protected by the controller.
  // Nothing in this fixture creates, opens, removes or reserves them on disk.
  walletPath = path.resolve(__dirname, '../unopened-stamp-spendability-wallet-fixture');
  messagePath = path.resolve(__dirname, '../unopened-stamp-spendability-message-fixture');
  phase = 'construction.absent-locations';
  assertAbsent(walletPath);
  assertAbsent(messagePath);
  pathsAdmitted = true;
  phase = 'construction.unopened-stores';
  const walletStore = new backend.walletStorage.LevelUtxoStore(walletPath);
  const messageStore = new backend.messageStorage.LevelMessageStore(messagePath);
  phase = 'construction.keyless-wallet';
  wallet = new backend.wallet.Wallet(walletStore, {
    networkName: 'testnet', numAddresses: 0, numChangeAddresses: 0,
  });
  phase = 'construction.inert-relay';
  const relay = new backend.relay.RelayClient('https://finney.invalid', wallet, {
    networkName: 'testnet', messageStore, getPubKey: () => null,
  });
  phase = 'construction.postconditions';
  assertAbsent(walletPath);
  assertAbsent(messagePath);
  assertKeyless();
  assert.equal(relay.token, undefined);
  const payload = relay.payloadConstructor;
  assert.equal(payload.networkName, 'testnet');

  function testnetAddress(key) {
    const address = key.toAddress('testnet');
    assert.ok(address.toString().startsWith('ectest:'));
    return address;
  }

  // Public synthetic scalar encodings, explicitly NOT real message hashes.
  const scalar1 = Buffer.alloc(32);
  scalar1[31] = 1;
  const scalar2 = Buffer.alloc(32);
  scalar2[31] = 2;
  let recipient;
  let recipientAddress;
  let stampPublicChild;
  let stampAddress;
  let parsedFunding;
  let stampOutput;
  let stampOutputIndex;
  let restoredRecipient;

  run(result.cases[0], () => {
    phase = 'synthetic-stamp-funding-roundtrip.disposable-identities';
    const donor = bitcore.PrivateKey.fromRandom('testnet');
    recipient = bitcore.PrivateKey.fromRandom('testnet');
    const donorAddress = testnetAddress(donor);
    recipientAddress = testnetAddress(recipient);

    phase = 'synthetic-stamp-funding-roundtrip.public-hd-0-0';
    const stampRoot = payload.constructStampHDPublicKey(scalar1, recipient.toPublicKey());
    assert.ok(stampRoot instanceof bitcore.HDPublicKey);
    stampPublicChild = stampRoot.deriveChild(0, false).deriveChild(0, false);
    stampAddress = testnetAddress(stampPublicChild.publicKey);
    const stampScript = bitcore.Script.buildPublicKeyHashOut(stampAddress).toHex();
    const donorScript = bitcore.Script.buildPublicKeyHashOut(donorAddress).toHex();
    assert.notEqual(stampScript, donorScript);

    phase = 'synthetic-stamp-funding-roundtrip.funding-accounting';
    const funding = new bitcore.Transaction()
      .from({
        txId: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
        outputIndex: 0,
        address: donorAddress.toString(),
        script: donorScript,
        satoshis: 100000,
      })
      .to(stampAddress, 90000).fee(1000).change(donorAddress);
    assert.equal(funding.inputs.length, 1);
    assert.equal(funding.outputs.length, 2);
    assert.equal(funding.inputAmount, 100000);
    assert.equal(funding.outputAmount, 99000);
    assert.equal(funding.inputAmount - funding.outputAmount, 1000);
    assert.equal(funding.getFee(), 1000);
    assert.equal(funding.getChangeOutput().satoshis, 9000);
    assert.equal(funding.getChangeOutput().script.toHex(), donorScript);

    phase = 'synthetic-stamp-funding-roundtrip.donor-signature';
    funding.sign(donor);
    const signatures = funding.getSignatures(donor);
    assert.equal(signatures.length, 1);
    assert.equal(funding.isFullySigned(), true);
    assert.equal(funding.inputs[0].isValidSignature(funding, signatures[0]), true);

    phase = 'synthetic-stamp-funding-roundtrip.checked-serialization';
    const fundingHex = funding.serialize();
    assert.ok(/^(?:[0-9a-f]{2})+$/i.test(fundingHex));
    phase = 'synthetic-stamp-funding-roundtrip.parse-wire-and-id';
    parsedFunding = new bitcore.Transaction(fundingHex);
    // Wire equality of already checked bytes only. Parsed inputs omit UTXO
    // metadata and are generic Input objects: do not mutate them, call their
    // signature methods, or attempt checked parsedFunding.serialize().
    assert.deepEqual(parsedFunding.toBuffer(), Buffer.from(fundingHex, 'hex'));
    assert.equal(parsedFunding.id, funding.id);
    assert.equal(parsedFunding.inputs.length, 1);
    assert.equal(parsedFunding.inputs[0].output, undefined);
    assert.equal(parsedFunding.outputs.length, 2);
    assert.equal(parsedFunding.outputAmount, 99000);

    phase = 'synthetic-stamp-funding-roundtrip.parsed-stamp-output';
    const matches = parsedFunding.outputs
      .map((output, index) => ({ output, index }))
      .filter(({ output }) => output.script.toHex() === stampScript);
    assert.equal(matches.length, 1);
    stampOutput = matches[0].output;
    stampOutputIndex = matches[0].index;
    assert.equal(stampOutput.satoshis, 90000);
    const change = parsedFunding.outputs[1 - stampOutputIndex];
    assert.equal(change.script.toHex(), donorScript);
    assert.equal(change.satoshis, 9000);
  });

  function freshUnsignedSpend() {
    assert.equal(stampOutput.satoshis, 90000);
    const spend = new bitcore.Transaction()
      .from({
        txId: parsedFunding.id,
        outputIndex: stampOutputIndex,
        script: stampOutput.script.toHex(),
        satoshis: stampOutput.satoshis,
      })
      .to(recipientAddress, 89000).fee(1000);
    assert.equal(spend.inputs.length, 1);
    assert.equal(spend.outputs.length, 1);
    assert.equal(spend.inputs[0].prevTxId.toString('hex'), parsedFunding.id);
    assert.equal(spend.inputs[0].outputIndex, stampOutputIndex);
    assert.equal(spend.inputs[0].output.script.toHex(), stampOutput.script.toHex());
    assert.equal(spend.inputAmount, 90000);
    assert.equal(spend.outputs[0].satoshis, 89000);
    assert.equal(spend.outputs[0].script.toHex(),
      bitcore.Script.buildPublicKeyHashOut(recipientAddress).toHex());
    assert.equal(spend.inputAmount - spend.outputAmount, 1000);
    assert.equal(spend.getFee(), 1000);
    assert.equal(spend.inputs[0].script.toHex(), '');
    assert.equal(spend.isFullySigned(), false);
    return spend;
  }

  run(result.cases[1], () => {
    phase = 'recipient-signs-parsed-stamp-output.memory-wif-roundtrip';
    restoredRecipient = bitcore.PrivateKey.fromWIF(recipient.toWIF());
    assert.equal(testnetAddress(restoredRecipient).toString(), recipientAddress.toString());
    phase = 'recipient-signs-parsed-stamp-output.private-hd-0-0';
    const privateRoot = payload.constructStampHDPrivateKey(scalar1, restoredRecipient);
    assert.ok(privateRoot instanceof bitcore.HDPrivateKey);
    const stampPrivateChild = privateRoot.deriveChild(0, false).deriveChild(0, false).privateKey;
    assert.deepEqual(stampPrivateChild.toPublicKey().toBuffer(), stampPublicChild.publicKey.toBuffer());
    const privateAddress = testnetAddress(stampPrivateChild);
    assert.equal(privateAddress.toString(), stampAddress.toString());
    assert.equal(bitcore.Script.buildPublicKeyHashOut(privateAddress).toHex(), stampOutput.script.toHex());

    phase = 'recipient-signs-parsed-stamp-output.new-spend-accounting';
    const spend = freshUnsignedSpend();
    phase = 'recipient-signs-parsed-stamp-output.stamp-signature';
    spend.sign(stampPrivateChild);
    const signatures = spend.getSignatures(stampPrivateChild);
    assert.equal(signatures.length, 1);
    assert.equal(spend.isFullySigned(), true);
    assert.equal(spend.inputs[0].isValidSignature(spend, signatures[0]), true);
    phase = 'recipient-signs-parsed-stamp-output.checked-serialization';
    assert.ok(/^(?:[0-9a-f]{2})+$/i.test(spend.serialize()));
  });

  run(result.cases[2], () => {
    function refusesWrongBinding(binding, makeWrongKey) {
      run(binding, () => {
        const prefix = 'wrong-bindings-do-not-sign.' + binding.name;
        phase = prefix + '.derive-key';
        const wrongKey = makeWrongKey();
        assert.notDeepEqual(wrongKey.toPublicKey().toBuffer(), stampPublicChild.publicKey.toBuffer());
        phase = prefix + '.fresh-unsigned-spend';
        const spend = freshUnsignedSpend();
        phase = prefix + '.no-signatures-before';
        assert.equal(spend.getSignatures(wrongKey).length, 0);
        phase = prefix + '.sign-and-remain-unsigned';
        spend.sign(wrongKey);
        assert.equal(spend.getSignatures(wrongKey).length, 0);
        assert.equal(spend.isFullySigned(), false);
        assert.equal(spend.inputs[0].script.toHex(), '');
      });
    }
    refusesWrongBinding(result.cases[2].bindings[0], () =>
      payload.constructStampHDPrivateKey(scalar2, restoredRecipient)
        .deriveChild(0, false).deriveChild(0, false).privateKey);
    refusesWrongBinding(result.cases[2].bindings[1], () => {
      const wrongRecipient = bitcore.PrivateKey.fromRandom('testnet');
      assert.notDeepEqual(wrongRecipient.toPublicKey().toBuffer(), recipient.toPublicKey().toBuffer());
      return payload.constructStampHDPrivateKey(scalar1, wrongRecipient)
        .deriveChild(0, false).deriveChild(0, false).privateKey;
    });
  });
} catch (error) {
  recordFailure(error);
} finally {
  // Read-only postconditions also run after a case/constructor failure. They
  // never close, delete, retry, or replace anything, and keep the first failure.
  if (pathsAdmitted) {
    postcondition('unopenedWalletPath', () => assertAbsent(walletPath));
    postcondition('unopenedMessagePath', () => assertAbsent(messagePath));
  }
  if (wallet) postcondition('keylessWallet', assertKeyless);
}

result.attemptedCases = result.cases.filter(item => item.status !== 'NOT_ATTEMPTED').length;
result.completedCases = result.cases.filter(item => item.status === 'PASS').length;
if (result.failedPhase === null) result.status = 'PASS';
process.stdout.write(JSON.stringify(result) + '\n');
