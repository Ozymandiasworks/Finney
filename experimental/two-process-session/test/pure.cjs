'use strict'

// Run directly with node, not an auto-discovering native/VM/test runner.
// These suites use only protocol, endpoint and process doubles. No fork occurs.
require('./protocol.test')
require('./worker.test')
require('./admission.test')
require('./coordinator.test')
require('./composition.test')
