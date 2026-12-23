/*
 * This file runs in a Node context (it's NOT transpiled by Babel), so use only
 * the ES6 features that are supported by your Node version. https://node.green/
 */

// Configuration for your app
// https://quasar.dev/quasar-cli/quasar-conf-js
/* eslint-env node */
/* eslint-disable @typescript-eslint/no-var-requires */
const path = require('path')
const { configure } = require('quasar/wrappers')

module.exports = configure(function (ctx) {
  const testnet = process.env.FINNEY_TESTNET_BUILD === '1'
  const localIndexer = process.env.FINNEY_LOCAL_TEST_INDEXER === '1'
  const localPort = process.env.FINNEY_SIMULATED_PORT || ''
  const mailboxPort = process.env.FINNEY_PACKAGED_MAILBOX_PORT || ''
  const windowsPackage = process.env.FINNEY_WINDOWS_PACKAGE_BUILD === '1'
  function retainStagedModulePaths(cfg) {
    if (!windowsPackage) return
    // Webpack computes module and chunk IDs relative to its staged project.
    // Following the dependency junction would make those IDs depend on TEMP.
    cfg.resolve.symlinks = false
    cfg.resolveLoader.symlinks = false
  }
  const { relayUrl, registryUrl, chronikUrl } = require('./src/utils/network-services')(testnet, localIndexer, localPort, mailboxPort)
  return {
    htmlVariables: {
      testnetBuild: testnet,
      connectionOrigins: [relayUrl, relayUrl.replace('http:', 'ws:'), registryUrl, chronikUrl, chronikUrl.replace(/^http/, 'ws')].join(' '),
    },
    // app boot file (/src/boot)
    // --> boot files are part of "main.js"
    // https://quasar.dev/quasar-cli/cli-documentation/boot-files
    boot: [
      'pinia',
      'i18n',
      'axios',
      'network-prefix',
      'setup-apis',
      ctx.mode.electron ? 'electron' : 'capacitor',
    ],

    // https://quasar.dev/quasar-cli/quasar-conf-js#Property%3A-css
    css: ['dialogs.scss', 'dark-mode.scss', 'light-mode.scss', 'app.scss'],

    // https://github.com/quasarframework/quasar/tree/dev/extras
    extras: [
      // 'ionicons-v4',
      // 'mdi-v5',
      // 'fontawesome-v5',
      // 'eva-icons',
      // 'themify',
      // 'line-awesome',
      // 'roboto-font-latin-ext', // this or either 'roboto-font', NEVER both!

      'roboto-font', // optional, you are not bound to it
      'material-icons', // optional, you are not bound to it
    ],

    // https://quasar.dev/quasar-cli/quasar-conf-js#Property%3A-framework
    framework: {
      iconSet: 'material-icons', // Quasar icon set
      lang: 'en-US', // Quasar language pack

      components: ['QSkeleton', 'QScrollObserver'],
      directives: [],

      // Quasar plugins
      plugins: ['Notify', 'Loading', 'Dialog'],
    },

    // https://quasar.dev/quasar-cli/cli-documentation/supporting-ie
    supportIE: false,

    // https://quasar.dev/quasar-cli/cli-documentation/supporting-ts
    supportTS: {
      tsCheckerConfig: {
        eslint: {
          enabled: true,
          files: './src/**/*.{ts,tsx,js,jsx,vue}',
        },
      },
    },

    // default values:
    // sourceFiles: {
    //   rootComponent: 'src/App.vue',
    //   router: 'src/router',
    //   store: 'src/store',
    //   indexHtmlTemplate: 'src/index.template.html',
    //   registerServiceWorker: 'src-pwa/register-service-worker.js',
    //   serviceWorker: 'src-pwa/custom-service-worker.js',
    //   electronMain: 'src-electron/electron-main.js',
    //   electronPreload: 'src-electron/electron-preload.js'
    // },

    // https://quasar.dev/quasar-cli/cli-documentation/prefetch-feature
    // preFetch: true

    // Full list of options: https://quasar.dev/quasar-cli/quasar-conf-js#Property%3A-build
    build: {
      env: {
        FINNEY_TESTNET_BUILD: testnet ? '1' : '0',
        FINNEY_LOCAL_TEST_INDEXER: localIndexer ? '1' : '0',
        FINNEY_SIMULATED_PORT: localPort,
        FINNEY_PACKAGED_MAILBOX_PORT: mailboxPort,
        FINNEY_LOCAL_RELAY_TOKEN: mailboxPort ? '' : require('./scripts/local-development-token')(),
      },
      // this is a configuration passed on
      // to the underlying Webpack
      devtool: 'source-map',

      vueRouterMode: 'hash', // available values: 'hash', 'history'

      // rtl: false, // https://quasar.dev/options/rtl-support
      // preloadChunks: true,
      // showProgress: false,
      // gzip: true,
      // analyze: true,

      // Options below are automatically set depending on the env, set them if you want to override
      // extractCSS: false,

      // https://quasar.dev/quasar-cli/cli-documentation/handling-webpack
      chainWebpack(chain) {
        const nodePolyfillWebpackPlugin = require('node-polyfill-webpack-plugin')
        chain.plugin('node-polyfill').use(nodePolyfillWebpackPlugin)
        // example for its content (adds linting)
        const ESLintPlugin = require('eslint-webpack-plugin')
        chain
          .plugin('eslint-webpack-plugin')
          .use(ESLintPlugin, [{ extensions: ['js'] }])
      },

      extendWebpack(cfg) {
        retainStagedModulePaths(cfg)
        cfg.resolve.modules = [
          path.resolve(__dirname, 'local_modules'),
          ...cfg.resolve.modules,
        ]
        // linting is slow in TS projects, we execute it only for production builds
        cfg.resolve.fallback = {
          fs: false,
          tls: false,
          net: false,
        }

        if (ctx.prod) {
          // Ensure we are copying our local_modules folder into place
          // before yarn install --production runs. Otherwise, we
          // will have issues.
          const CopyWebpackPlugin = require('copy-webpack-plugin')
          cfg.plugins.push(
            new CopyWebpackPlugin({
              patterns: [
                {
                  from: 'local_modules',
                  to: path.join(cfg.output.path, 'local_modules'),
                },
              ],
            }),
          )

          cfg.module.rules.push({
            test: /\.xpriv_generate\.js$/,
            loader: 'worker-loader',
            exclude: /node_modules/,
          })
        }
      },
    },

    // Full list of options: https://quasar.dev/quasar-cli/quasar-conf-js#Property%3A-devServer
    devServer: {
      https: false,
      port: 8080,
      open: true, // opens browser window automatically
    },

    // animations: 'all', // --- includes all animations
    // https://quasar.dev/options/animations
    animations: [],

    // https://quasar.dev/quasar-cli/developing-ssr/configuring-ssr
    ssr: {
      pwa: false,
    },

    // https://quasar.dev/quasar-cli/developing-pwa/configuring-pwa
    pwa: {
      workboxPluginMode: 'GenerateSW', // 'GenerateSW' or 'InjectManifest'
      workboxOptions: {
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
      },
      manifest: {
        name: 'Finney',
        short_name: 'Finney',
        description: 'Private eCash (XEC) cryptomessenger with recipient-spendable message stamps',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#ffffff',
        theme_color: '#027be3',
        icons: [
          {
            src: 'icons/icon-128x128.png',
            sizes: '128x128',
            type: 'image/png',
          },
          {
            src: 'icons/icon-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'icons/icon-256x256.png',
            sizes: '256x256',
            type: 'image/png',
          },
          {
            src: 'icons/icon-384x384.png',
            sizes: '384x384',
            type: 'image/png',
          },
          {
            src: 'icons/icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
        ],
      },
    },

    // Full list of options: https://quasar.dev/quasar-cli/developing-cordova-apps/configuring-cordova
    cordova: {
      // noIosLegacyBuildFlag: true, // uncomment only if you know what you are doing
    },

    // Full list of options: https://quasar.dev/quasar-cli/developing-capacitor-apps/configuring-capacitor
    capacitor: {
      hideSplashscreen: true,
      iosStatusBarPadding: true,
    },

    // Full list of options: https://quasar.dev/quasar-cli/developing-electron-apps/configuring-electron
    electron: {
      bundler: 'builder', // 'packager' or 'builder'

      builder: {
        // https://www.electron.build/configuration/configuration

        appId: 'org.cashweb.finney',
        asarUnpack: ['node_modules/@signalapp/libsignal-client/prebuilds/**'],
        extraFiles: [{ from: 'src-electron/icons', to: 'resources/icons' }],
        publish: [],

        linux: {
          category: 'Utility',
          target: 'AppImage',
          icon: 'src-electron/icons/linux-512x512.png',
        },
      },

      // More info: https://quasar.dev/quasar-cli/developing-electron-apps/node-integration

      extendWebpackMain(cfg) {
        retainStagedModulePaths(cfg)
        const externals = Array.isArray(cfg.externals)
          ? cfg.externals
          : cfg.externals
          ? [cfg.externals]
          : []
        externals.push({
          '@signalapp/libsignal-client':
            'commonjs @signalapp/libsignal-client',
        })
        cfg.externals = externals
      },

      extendWebpackPreload: retainStagedModulePaths,
    },
  }
})
