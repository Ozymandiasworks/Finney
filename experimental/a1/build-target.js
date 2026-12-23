const path = require('path')

function resolveBuildTarget(args, root, networks) {
  if ((args.length !== 1 && args.length !== 3) || !networks.includes(args[0])) return null
  if (args.length === 3 && (args[1] !== '--build-id' ||
      typeof args[2] !== 'string' || args[2].length !== 32 || !/^[0-9a-f]{32}$/.test(args[2]))) {
    return null
  }
  const network = args[0]
  const destination = args.length === 1
    ? path.join(root, 'dist', 'a1', network)
    : path.join(root, 'dist', 'a1', 'builds', args[2], network)
  return { network, destination }
}

module.exports = { resolveBuildTarget }
