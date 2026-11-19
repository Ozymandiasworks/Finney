'use strict';

const assert = require('node:assert/strict');
// Import the actual fixture formatter. The entry guard must prevent main/DB work.
const { errorRecord } = require('./test-backend-lifecycle.cjs');
const cases = [];
function run(name, body) {
  body();
  cases.push({ name, status: 'PASS' });
}

run('simple-and-primitive-errors', () => {
  assert.deepEqual(errorRecord(new Error('read failed')), {
    name: 'Error', message: 'read failed',
  });
  assert.deepEqual(errorRecord(42), { name: 'number', message: '42' });
});

run('open-and-cleanup-causes-retained', () => {
  const failure = new Error('Unable to open wallet databases', {
    cause: new Error('native open failed'),
  });
  failure.cleanupError = new Error('cleanup failed', {
    cause: new Error('native close failed'),
  });
  const record = errorRecord(failure);
  assert.equal(record.cause.message, 'native open failed');
  assert.equal(record.cleanupError.message, 'cleanup failed');
  assert.equal(record.cleanupError.cause.message, 'native close failed');
});

run('wallet-operation-and-close-details-retained', () => {
  const operation = new Error('Wallet database put failed', {
    cause: new Error('write failed'),
  });
  operation.operation = 'put';
  const failure = new Error('Unable to complete wallet database shutdown');
  failure.operationError = operation;
  failure.outpointsCloseError = new Error('outpoints close failed');
  failure.metadataCloseError = new Error('metadata close failed');
  failure.outpointsClosed = false;
  failure.metadataClosed = true;
  const record = errorRecord(failure);
  assert.equal(record.operationError.operation, 'put');
  assert.equal(record.operationError.cause.message, 'write failed');
  assert.equal(record.outpointsCloseError.message, 'outpoints close failed');
  assert.equal(record.metadataCloseError.message, 'metadata close failed');
  assert.equal(record.outpointsClosed, false);
  assert.equal(record.metadataClosed, true);
});

run('cycles-and-depth-are-explicitly-bounded', () => {
  const cycle = new Error('cycle');
  cycle.cause = cycle;
  assert.equal(errorRecord(cycle).cause.circular, true);
  let chain = new Error('leaf');
  for (let index = 5; index >= 0; index--) chain = new Error('level-' + index, { cause: chain });
  let bounded = errorRecord(chain);
  for (let depth = 0; depth < 4; depth++) bounded = bounded.cause;
  assert.equal(bounded.detailsTruncated, true);
  assert.equal(bounded.cause, undefined);
});

process.stdout.write(JSON.stringify({
  fixture: 'backend-lifecycle-error-details', status: 'PASS', cases,
  databaseOrNativeImports: false,
}) + '\n');
