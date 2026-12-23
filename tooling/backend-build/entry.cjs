'use strict';

// Eagerly expose the actual emitted module namespaces. No adapter or instances.
module.exports.wallet = require('../../dist-backend/src/cashweb/wallet/index.js');
module.exports.relay = require('../../dist-backend/src/cashweb/relay/index.js');
module.exports.messageStorage = require('../../dist-backend/src/cashweb/relay/storage/level-storage.js');
module.exports.walletStorage = require('../../dist-backend/src/cashweb/wallet/storage/level-storage.js');
module.exports.protocol = require('../../dist-backend/src/cashweb/relay/relay_pb.js');
