'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

try {
  assert.equal(process.argv.length, 2, 'This configuration test takes no arguments');
  // Only the actual plain configuration is loaded; no entry or webpack import.
  const config = require('../tooling/backend-build/webpack.config.cjs');
  const root = path.resolve(__dirname, '..');
  assert.equal(config.context, root);
  assert.equal(config.target, 'node');
  assert.equal(config.mode, 'none');
  assert.equal(config.entry, path.join(root, 'tooling/backend-build/entry.cjs'));
  assert.equal(config.output.path, path.join(root, 'dist-backend-bundle'));
  assert.equal(config.output.filename, 'finney-backend.cjs');
  assert.deepEqual(config.output.library, { type: 'commonjs2' });
  assert.equal(config.output.clean, false);
  assert.equal(config.resolve.alias.src, path.join(root, 'dist-backend/src'));
  assert.deepEqual(config.resolve.extensions, ['.js', '.json', '.cjs']);
  assert.equal(config.externalsPresets.node, true);
  assert.equal(config.externalsType, 'commonjs');
  assert.equal(config.node, false);
  assert.equal(config.devtool, false);
  assert.equal(config.cache, false);
  assert.equal(config.watch, false);
  assert.equal(config.optimization.minimize, false);
  assert.equal(config.optimization.splitChunks, false);
  assert.equal(config.optimization.runtimeChunk, false);
  assert.equal(config.externals.length, 1);

  const internal = [
    'src', 'src/utils/constants', 'src/cashweb/relay/relay_pb.js',
    'src\\cashweb\\wallet\\index.js',
    '.', '..', './relay_pb', '../wallet/helpers',
    '.\\relay_pb', '..\\wallet\\helpers',
    '/isolated/dist-backend/src/utils/constants.js',
    'C:\\isolated\\dist-backend\\src\\utils\\constants.js',
    'C:/isolated/dist-backend/src/utils/constants.js',
    '\\\\server\\share\\dist-backend\\src\\utils\\constants.js',
  ];
  const external = [
    'assert', 'events', 'path', 'node:fs', 'fs/promises', 'node:fs/promises',
    'atob', 'axios', 'bitcore-lib-xec', 'bluebird', 'btoa',
    'google-protobuf', 'isomorphic-ws', 'level', 'node-forge', 'vcf',
    'google-protobuf/google/protobuf/any_pb.js',
    '@scope/package', '@scope/package/subpath', '@scope/src/helpers',
    'src-extra', 'src-extra/helpers',
  ];
  const classify = config.externals[0];
  let classificationCases = 0;
  for (const [requests, bundled] of [[internal, true], [external, false]]) {
    for (const request of requests) {
      let calls = 0;
      classify({ request }, (error, result) => {
        calls += 1;
        assert.ifError(error);
        assert.equal(result, bundled ? undefined : 'commonjs ' + request, request);
      });
      assert.equal(calls, 1, 'Expected one synchronous callback for ' + request);
      classificationCases += 1;
    }
  }
  assert.ok(classificationCases > 0);
  console.log(JSON.stringify({
    fixture: 'backend-bundle-config', status: 'PASS', classificationCases,
  }));
} catch (error) {
  process.exitCode = 1;
  console.error(JSON.stringify({
    fixture: 'backend-bundle-config', status: 'FAIL',
    error: error instanceof Error ? error.message : String(error),
  }));
}
