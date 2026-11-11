'use strict'

// Explicit pure-only list. Do not auto-discover the guest-gated contract suite
// or the packaged Windows collector. No client process or native addon launches.
require('./peer-window.test')
require('./preparation-history.test')
require('./readiness-evidence.test')
require('./shutdown.test')
require('./worker-package.test')
