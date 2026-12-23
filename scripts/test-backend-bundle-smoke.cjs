'use strict';

// FUTURE controller-invoked fixture. Do not run against the Chat source packet.
// The existing external controller owns staging, timeout, capture and isolation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const result = {
  fixture: 'backend-bundle-smoke',
  status: 'FAIL',
  cases: [],
};
let phase = 'arguments';

function roundTrip(PayloadEntry, kind, body, expectedHex) {
  // Fixed short fixtures only; this is not a general protobuf test program.
  assert.ok(Buffer.byteLength(kind, 'utf8') > 0);
  assert.ok(Buffer.byteLength(kind, 'utf8') <= 32);
  assert.ok(body.length > 0 && body.length <= 32);
  const expected = Buffer.from(expectedHex, 'hex');
  const entry = new PayloadEntry();
  entry.setKind(kind);
  entry.setBody(new Uint8Array(body));
  assert.equal(entry.getKind(), kind);
  assert.deepEqual(Buffer.from(entry.getBody_asU8()), body);

  const serialized = entry.serializeBinary();
  assert.ok(serialized instanceof Uint8Array);
  assert.deepEqual(Buffer.from(serialized), expected);
  const decoded = PayloadEntry.deserializeBinary(serialized);
  assert.ok(decoded instanceof PayloadEntry);
  assert.equal(decoded.getKind(), kind);
  assert.deepEqual(Buffer.from(decoded.getBody_asU8()), body);
  assert.deepEqual(decoded.getHeadersList(), []);
  assert.deepEqual(Buffer.from(decoded.serializeBinary()), expected);
}

try {
  const args = process.argv.slice(2);
  assert.ok(
    args.length === 4 && args[0] === '--bundle' && args[2] === '--sha256',
    'Usage: node scripts/test-backend-bundle-smoke.cjs --bundle <absolute file> --sha256 <64 hex digits>',
  );
  const bundlePath = args[1];
  assert.ok(path.isAbsolute(bundlePath) && !bundlePath.includes('\0') &&
    (process.platform !== 'win32' || path.parse(bundlePath).root.length > 1),
    '--bundle must be an explicit absolute file path (fully qualified on Windows)');
  assert.match(args[3], /^[0-9a-fA-F]{64}$/, '--sha256 must contain exactly 64 hex digits');
  const expectedSha256 = args[3].toLowerCase();

  phase = 'artifact-checks';
  // Ordinary sequential checks: not atomic path/TOCTOU protection and not
  // security authentication. The hash covers this file, not external packages.
  // The controller must protect the staged path and genuine dependency closure.
  const stat = fs.lstatSync(bundlePath);
  assert.ok(stat.isFile() && stat.size > 0, '--bundle must name a nonempty regular file');
  const actualSha256 = crypto.createHash('sha256')
    .update(fs.readFileSync(bundlePath)).digest('hex');
  result.bundleSha256 = actualSha256;
  assert.equal(actualSha256, expectedSha256, 'Bundle SHA-256 mismatch');

  phase = 'namespace-exports';
  // This is the real artifact load. External package import-time behavior is
  // unverified until the admitted closure runs under the existing controller.
  // Do not install loaders, replace imports, instantiate clients or open stores.
  const backend = require(bundlePath);
  assert.ok(backend !== null && typeof backend === 'object');
  assert.deepEqual(Object.keys(backend).sort(),
    ['messageStorage', 'protocol', 'relay', 'wallet', 'walletStorage']);
  for (const name of ['wallet', 'relay', 'messageStorage', 'walletStorage', 'protocol']) {
    assert.ok(backend[name] !== null && typeof backend[name] === 'object',
      `${name} must expose the compiled module namespace`);
  }
  assert.equal(typeof backend.wallet.Wallet, 'function');
  assert.equal(typeof backend.relay.ReadOnlyRelayClient, 'function');
  assert.equal(typeof backend.relay.RelayClient, 'function');
  assert.equal(backend.relay.default, backend.relay.RelayClient);
  assert.equal(typeof backend.messageStorage.LevelMessageStore, 'function');
  assert.equal(typeof backend.walletStorage.LevelUtxoStore, 'function');
  for (const name of ['Header', 'ProfileEntry', 'Profile', 'PayloadEntry',
    'Payload', 'StampOutpoints', 'Stamp', 'Message', 'MessageSet',
    'PushError', 'PushErrors', 'MessagePage', 'PayloadPage']) {
    assert.equal(typeof backend.protocol[name], 'function', `protocol.${name}`);
  }
  const PayloadEntry = backend.protocol.PayloadEntry;
  assert.equal(typeof PayloadEntry, 'function');
  assert.equal(typeof PayloadEntry.deserializeBinary, 'function');
  for (const name of ['setKind', 'getKind', 'setBody', 'getBody_asU8',
    'getHeadersList', 'serializeBinary']) {
    assert.equal(typeof PayloadEntry.prototype[name], 'function', `PayloadEntry.${name}`);
  }
  result.cases.push({ name: phase, status: 'PASS' });

  // relay_pb.js writes kind as field 1 (0a) and body as field 3 (1a).
  // Each literal wire vector includes the exact field lengths and body bytes.
  phase = 'payload-ascii';
  roundTrip(PayloadEntry, 'text', Buffer.from('Finney', 'ascii'),
    '0a04746578741a0646696e6e6579');
  result.cases.push({ name: phase, status: 'PASS' });

  phase = 'payload-utf8-zero';
  roundTrip(PayloadEntry, 'text/\u03c0', Buffer.from('A\0caf\u00e9 \u96ea', 'utf8'),
    '0a07746578742fcf801a0b4100636166c3a920e99baa');
  result.cases.push({ name: phase, status: 'PASS' });
  assert.equal(result.cases.length, 3);
  result.status = 'PASS';
} catch (error) {
  result.failedAt = phase;
  result.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
}

// Imported packages may emit their own output. Capture stdout/stderr unchanged
// and identify this fixture's one JSON result by its `fixture` field.
// No process.exit, timeout helper or cleanup: the controller owns termination.
process.stdout.write(`${JSON.stringify(result)}\n`);
