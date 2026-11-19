'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function errorText(error) {
  return error && typeof error.message === 'string' ? error.message : String(error);
}

async function main() {
  if (process.argv.length !== 2) {
    throw new Error('This one-shot command accepts no arguments.');
  }

  const webpack = require('webpack');
  if (webpack.version !== '5.76.0') {
    throw new Error('Expected the admitted webpack 5.76.0 tool snapshot.');
  }
  const config = require('../tooling/backend-build/webpack.config.cjs');
  const compiler = webpack(config);
  let fatal;
  let stats;
  try {
    stats = await new Promise((resolve, reject) => {
      compiler.run((error, result) => error ? reject(error) : resolve(result));
    });
  } catch (error) {
    fatal = error;
  }

  let closeError;
  try {
    await new Promise((resolve, reject) => {
      compiler.close(error => error ? reject(error) : resolve());
    });
  } catch (error) {
    closeError = error;
  }

  const info = stats ? stats.toJson({ all: false, errors: true, warnings: true }) : {};
  const errors = [];
  if (fatal) errors.push({ phase: 'run', message: errorText(fatal) });
  if (!stats && !fatal) errors.push({ phase: 'run', message: 'No compilation result.' });
  for (const error of info.errors || []) {
    errors.push({ phase: 'compile', message: errorText(error) });
  }
  if (closeError) errors.push({ phase: 'close', message: errorText(closeError) });
  const warnings = (info.warnings || []).map(errorText);
  if (errors.length !== 0) {
    console.error(JSON.stringify({
      fixture: 'backend-library-build', status: 'FAIL',
      webpack: webpack.version, errors, warnings,
    }));
    process.exitCode = 1;
    return;
  }

  const artifact = path.join(config.output.path, config.output.filename);
  const item = fs.lstatSync(artifact);
  if (!item.isFile() || item.isSymbolicLink()) {
    throw new Error('The emitted backend artifact is not a regular file.');
  }
  const bytes = fs.readFileSync(artifact);
  console.log(JSON.stringify({
    fixture: 'backend-library-build', status: 'PASS',
    webpack: webpack.version, compilerClosed: true,
    artifact, bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    errors: [], warnings,
  }));
}

main().catch(error => {
  console.error(JSON.stringify({
    fixture: 'backend-library-build', status: 'FAIL',
    errors: [{ phase: 'setup-or-artifact', message: errorText(error) }],
  }));
  process.exitCode = 1;
});
