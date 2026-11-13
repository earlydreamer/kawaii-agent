const { withAppBuildGradle } = require('expo/config-plugins');

const CMAKE_VERSION_PATTERN = /(cmake\s*\{\s*version\s+")[^"]*(")/;

// app/build.gradle의 android 블록에 CMake 버전을 고정한다. 이미 있으면 버전만 바꾼다.
function setCmakeVersion(gradleText, version) {
  if (CMAKE_VERSION_PATTERN.test(gradleText)) {
    return gradleText.replace(CMAKE_VERSION_PATTERN, `$1${version}$2`);
  }
  const androidLine = /^android\s*\{[^\n]*\n/m.exec(gradleText);
  if (!androidLine) {
    throw new Error('app/build.gradle에 android 블록이 없어.');
  }
  const block = [
    '    externalNativeBuild {',
    '        cmake {',
    `            version "${version}"`,
    '        }',
    '    }',
    '',
  ].join('\n');
  const insertAt = androidLine.index + androidLine[0].length;
  return gradleText.slice(0, insertAt) + block + gradleText.slice(insertAt);
}

const withAndroidCmakeVersion = (config, { version = '3.31.6' } = {}) =>
  withAppBuildGradle(config, (c) => {
    c.modResults.contents = setCmakeVersion(c.modResults.contents, version);
    return c;
  });

module.exports = withAndroidCmakeVersion;
module.exports.setCmakeVersion = setCmakeVersion;
