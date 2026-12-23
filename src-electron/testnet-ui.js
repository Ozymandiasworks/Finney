const fs = require('fs')
const path = require('path')

const scheme = 'finney-testnet'
const base = scheme + '://wallet/'
const entry = base + 'index.html'
const types = {
  html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css',
  png: 'image/png', ico: 'image/x-icon', jpg: 'image/jpeg', svg: 'image/svg+xml',
  woff: 'font/woff', woff2: 'font/woff2',
}

// Serve only the compiled public renderer assets. Main, preload, dependency
// files and wallet data are outside the URL map.
function registerTestnetUi(protocol, root) {
  const assets = new Map()
  function add(relative) {
    const mime = types[path.extname(relative).slice(1)]
    if (typeof mime === 'string') assets.set(base + relative, { file: path.join(root, relative), mime })
  }
  add('index.html')
  add('news.jpg')
  for (const folder of ['js', 'css', 'fonts', 'img', 'icons']) {
    for (const name of fs.readdirSync(path.join(root, folder))) {
      add(folder + '/' + name)
    }
  }
  protocol.handle(scheme, async request => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 })
    const asset = assets.get(request.url)
    if (!asset) return new Response(null, { status: 404 })
    const body = request.method === 'HEAD' ? null : await fs.promises.readFile(asset.file)
    return new Response(body, { headers: { 'Content-Type': asset.mime, 'X-Content-Type-Options': 'nosniff' } })
  })
}

module.exports = { scheme, entry, registerTestnetUi }
