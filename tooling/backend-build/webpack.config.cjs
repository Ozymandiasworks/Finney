'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const outputDirectory = path.join(root, 'dist-backend-bundle');

// Webpack 5 callback API. Preserve the complete package/subpath specifier.
// Internal aliases must be checked before the general bare-package rule.
function externalizeRuntime({ request }, callback) {
  if (typeof request !== 'string' || request.length === 0) return callback();
  const internal = request === 'src' || /^src[\\/]/.test(request);
  const relative = request === '.' || request === '..' || /^\.{1,2}[\\/]/.test(request);
  const absolute = path.posix.isAbsolute(request) || path.win32.isAbsolute(request);
  if (internal || relative || absolute) return callback();
  return callback(null, 'commonjs ' + request);
}

// Requiring this plain config performs no writes and does not load webpack.
// The actual one-shot build exclusively creates its output directory first.
const freshOutput = {
  apply(compiler) {
    compiler.hooks.beforeRun.tap('FreshBackendBundleOutput', () => {
      try {
        fs.mkdirSync(outputDirectory);
      } catch (error) {
        if (error.code === 'EEXIST') {
          throw new Error('Refusing to reuse ' + outputDirectory +
            '; preserve earlier evidence and choose a fresh isolated project.');
        }
        throw error;
      }
    });
    compiler.hooks.watchRun.tap('FreshBackendBundleOutput', () => {
      throw new Error('Backend bundling requires a one-shot build, not watch mode.');
    });
  },
};

module.exports = {
  context: root,
  mode: 'none',
  target: 'node',
  entry: path.join(__dirname, 'entry.cjs'),
  output: {
    path: outputDirectory,
    filename: 'finney-backend.cjs',
    library: { type: 'commonjs2' },
    clean: false,
  },
  resolve: {
    alias: { src: path.join(root, 'dist-backend/src') },
    extensions: ['.js', '.json', '.cjs'],
    mainFields: ['main'],
  },
  externalsPresets: { node: true },
  externalsType: 'commonjs',
  externals: [externalizeRuntime],
  node: false,
  devtool: false,
  cache: false,
  watch: false,
  optimization: {
    minimize: false,
    splitChunks: false,
    runtimeChunk: false,
    moduleIds: 'deterministic',
    chunkIds: 'deterministic',
  },
  plugins: [freshOutput],
};
