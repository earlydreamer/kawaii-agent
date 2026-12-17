const { withAppBuildGradle } = require('expo/config-plugins');

const marker = '// Kawaii: release는 기본 미서명이며 내부 QA에서만 debug 키를 사용한다.';
const releaseBlock = /(^[ \t]*buildTypes\s*\{\s*\r?\n[\s\S]*?^[ \t]*release\s*\{\s*\r?\n)([\s\S]*?)(^[ \t]{8}\})/m;
const debugSigning = /^[ \t]*signingConfig[ \t]+signingConfigs\.debug[ \t]*$/gm;
const guardedSigning = [
  `            ${marker}`,
  "            def qaSigning = project.findProperty('kawaiiQaSigning')",
  "            if (qaSigning != null && qaSigning != 'true' && qaSigning != 'false') {",
  "                throw new GradleException('kawaiiQaSigning은 true 또는 false여야 합니다.')",
  '            }',
  "            if (qaSigning == 'true') {",
  '                signingConfig signingConfigs.debug',
  '            }',
].join('\n');

function setReleaseSigning(text) {
  const match = releaseBlock.exec(text);
  if (!match) throw new Error('Android release 빌드 유형을 찾지 못했습니다.');
  const body = match[2];
  if (text.includes(marker)) {
    const canonical = body.includes(guardedSigning) && body.indexOf(guardedSigning) === body.lastIndexOf(guardedSigning);
    if (!canonical || text.indexOf(marker) !== text.lastIndexOf(marker)
      || (body.match(/^[ \t]*signingConfig\b/gm) ?? []).length !== 1) throw new Error('Android release 서명 설정이 예상과 다릅니다.');
    return text;
  }
  if ([...body.matchAll(debugSigning)].length !== 1 || (body.match(/^[ \t]*signingConfig\b/gm) ?? []).length !== 1) {
    throw new Error('Android release 서명 설정이 예상과 다릅니다.');
  }
  const updated = body.replace(debugSigning, guardedSigning);
  return text.slice(0, match.index) + match[1] + updated + match[3] + text.slice(match.index + match[0].length);
}

const withAndroidReleaseSigning = config => withAppBuildGradle(config, next => {
  if (next.modResults.language !== 'groovy') throw new Error('Groovy Android Gradle 프로젝트가 필요합니다.');
  next.modResults.contents = setReleaseSigning(next.modResults.contents);
  return next;
});
module.exports = withAndroidReleaseSigning;
module.exports.setReleaseSigning = setReleaseSigning;
