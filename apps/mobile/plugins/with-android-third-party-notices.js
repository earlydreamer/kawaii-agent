const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');

const NOTICE_FILES = ['LICENSE', 'ASSET_LICENSE.md', 'THIRD_PARTY_NOTICES.md'];

// Copies repository license and third-party notice files into Android app assets.
function copyNoticeFiles(repoRoot, assetsDir) {
  fs.mkdirSync(assetsDir, { recursive: true });
  for (const fileName of NOTICE_FILES) {
    const sourcePath = path.join(repoRoot, fileName);
    if (!fs.existsSync(sourcePath)) {
      throw new Error(`ERR_ANDROID_NOTICE_MISSING: required notice file not found: ${fileName}`);
    }
    fs.copyFileSync(sourcePath, path.join(assetsDir, fileName));
  }
}

const withAndroidThirdPartyNotices = (config) =>
  withDangerousMod(config, [
    'android',
    (modConfig) => {
      const repoRoot = path.resolve(modConfig.modRequest.projectRoot, '..', '..');
      const assetsDir = path.join(modConfig.modRequest.platformProjectRoot, 'app', 'src', 'main', 'assets');
      copyNoticeFiles(repoRoot, assetsDir);
      return modConfig;
    },
  ]);

module.exports = withAndroidThirdPartyNotices;
module.exports.NOTICE_FILES = NOTICE_FILES;
module.exports.copyNoticeFiles = copyNoticeFiles;
