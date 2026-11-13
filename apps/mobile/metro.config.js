const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.watchFolders = [
  path.resolve(__dirname, '../../vendor/hermes-shared'),
  path.resolve(__dirname, '../../src/shared'),
  path.resolve(__dirname, '../../src/renderer/assets/char'),
];
// Upstream uses ESM .js imports pointing at TypeScript source. Keep vendor bytes intact.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (context.originModulePath.includes('hermes-shared') && moduleName.endsWith('.js')) {
    return context.resolveRequest(context, moduleName.slice(0, -3), platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};
module.exports = config;
