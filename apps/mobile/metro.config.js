const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.watchFolders = [
  path.resolve(__dirname, '../../vendor/hermes-shared'),
  path.resolve(__dirname, '../../src/shared'),
  path.resolve(__dirname, '../../src/renderer/assets/char'),
];
// 앱 바깥 파일(vendor, src/shared, 데스크톱 캐릭터 PNG)도 앱 node_modules에서 패키지를 찾는다.
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')];
// Upstream uses ESM .js imports pointing at TypeScript source. Keep vendor bytes intact.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (context.originModulePath.includes('hermes-shared') && moduleName.endsWith('.js')) {
    return context.resolveRequest(context, moduleName.slice(0, -3), platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};
module.exports = config;
