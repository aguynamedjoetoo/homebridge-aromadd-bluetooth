'use strict';
const { AromaddPlatform, PLATFORM } = require('./lib/platform');

module.exports = (api) => api.registerPlatform(PLATFORM, AromaddPlatform);
