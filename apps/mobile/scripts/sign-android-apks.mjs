import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { constants, promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ID = 'dev.earlydreamer.kawaiihermes';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const NAMES = { phone: 'kawaii-hermes-phone.apk', watch: 'kawaii-hermes-watch.apk', sums: 'SHA256SUMS.txt' };
const ENV_KEYS = ['KAWAII_ANDROID_KEYSTORE', 'KAWAII_ANDROID_KEY_ALIAS', 'KAWAII_ANDROID_STORE_PASSWORD', 'KAWAII_ANDROID_KEY_PASSWORD', 'KAWAII_ANDROID_CERT_SHA256'];

export function parseArgs(args) {
  const names = new Set(['phone', 'watch', 'build-tools', 'java', 'output']);
  const result = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index]?.startsWith('--') ? args[index].slice(2) : '';
    if (!names.has(key) || Object.hasOwn(result, key) || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('폰·워치 APK, build-tools, Java, 새 출력 폴더를 각각 한 번 지정해야 합니다.');
    result[key] = args[index + 1];
  }
  if ([...names].some(key => !result[key])) throw new Error('폰·워치 APK, build-tools, Java, 새 출력 폴더를 모두 지정해야 합니다.');
  if (Object.values(result).some(value => !path.isAbsolute(value))) throw new Error('모든 경로는 절대 경로여야 합니다.');
  return result;
}

export function fingerprint(value) {
  if (typeof value !== 'string' || !/^(?:[a-fA-F0-9]{64}|[a-fA-F0-9]{2}(?::[a-fA-F0-9]{2}){31})$/.test(value)) throw new Error('인증서 SHA-256 지문 형식이 올바르지 않습니다.');
  return value.replaceAll(':', '').toLowerCase();
}

export function parseBadging(text) {
  const header = /^package:\s+([^\r\n]+)$/m.exec(text)?.[1] ?? '';
  const id = /(?:^|\s)name='([^']+)'/.exec(header)?.[1];
  const rawVersion = /(?:^|\s)versionCode='(\d+)'/.exec(header)?.[1];
  const versionCode = Number(rawVersion);
  const watch = /^[ \t]*uses-feature:\s*(?:name=)?'android\.hardware\.type\.watch'(?:\s|$)/m.test(text);
  if (!id || !rawVersion || !Number.isSafeInteger(versionCode) || versionCode <= 0) throw new Error('APK 패키지 또는 양의 versionCode를 확인하지 못했습니다.');
  if (/^application-debuggable(?:[:\s]|$)/m.test(text)) throw new Error('디버그 가능 APK는 서명할 수 없습니다.');
  return { id, watch, versionCode };
}

export function verifiedFingerprint(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim());
  const counts = lines.filter(line => /^Number of signers\b/.test(line));
  const digests = lines.filter(line => line.includes('certificate SHA-256 digest'));
  if (counts.length !== 1 || counts[0] !== 'Number of signers: 1' || digests.length !== 1) {
    throw new Error('APK 서명자의 인증서를 하나로 확인하지 못했습니다.');
  }
  const signer = /^(?:Signer #1 |V(?:1|2|3(?:\.0|\.1)?|4) Signer: )certificate SHA-256 digest:[ \t]*([a-fA-F0-9:]+)$/.exec(digests[0]);
  if (!signer) throw new Error('APK 서명자의 인증서를 하나로 확인하지 못했습니다.');
  return fingerprint(signer[1]);
}

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function repositoryRoots(root) {
  const checkout = await fs.realpath(root);
  const roots = [checkout];
  const marker = path.join(checkout, '.git');
  let info;
  try {
    info = await fs.stat(marker);
  } catch (error) {
    if (error?.code === 'ENOENT') return roots; // Git이 없는 소스 사본도 그 사본 경계는 보호한다.
    throw new Error('Git worktree 경로를 확인하지 못했습니다.');
  }
  try {
    if (info.isFile()) {
      const match = /^gitdir:\s*(.+)\s*$/im.exec(await fs.readFile(marker, 'utf8'));
      if (!match) throw new Error();
      const gitDir = await fs.realpath(path.resolve(checkout, match[1].trim()));
      const common = (await fs.readFile(path.join(gitDir, 'commondir'), 'utf8')).trim();
      const gitCommon = await fs.realpath(path.resolve(gitDir, common));
      roots.push(path.dirname(gitCommon));
    } else if (!info.isDirectory()) throw new Error();
  } catch { throw new Error('Git worktree 경로를 확인하지 못했습니다.'); }
  return roots;
}

async function regularFile(value, label) {
  try {
    const resolved = await fs.realpath(value);
    if (!(await fs.stat(resolved)).isFile()) throw new Error();
    return resolved;
  } catch { throw new Error(`${label} 파일을 확인하지 못했습니다.`); }
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest('hex');
}

/** 서명된 APK의 v1 항목과 v2 이상 signing block을 거절한다. ZIP64는 지원하지 않는다. */
export async function assertUnsignedApk(file) {
  const handle = await fs.open(file, 'r');
  try {
    const read = async (buffer, position) => {
      const result = await handle.read(buffer, 0, buffer.length, position);
      if (result.bytesRead !== buffer.length) throw new Error('APK ZIP을 끝까지 읽지 못했습니다.');
    };
    const { size } = await handle.stat();
    if (size < 22) throw new Error('올바른 APK ZIP이 아닙니다.');
    const length = Math.min(size, 65557);
    const tail = Buffer.alloc(length);
    await read(tail, size - length);
    let end = -1;
    for (let i = length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === length) { end = i; break; }
    }
    if (end < 0) throw new Error('APK ZIP의 끝을 확인하지 못했습니다.');
    const entries = tail.readUInt16LE(end + 10);
    const centralSize = tail.readUInt32LE(end + 12);
    const centralOffset = tail.readUInt32LE(end + 16);
    if (tail.readUInt16LE(end + 4) !== 0 || tail.readUInt16LE(end + 6) !== 0 || tail.readUInt16LE(end + 8) !== entries
      || entries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff || centralSize > 64 * 1024 * 1024
      || centralOffset + centralSize !== size - length + end) throw new Error('지원하지 않거나 손상된 APK ZIP입니다.');
    if (centralOffset >= 16) {
      const magic = Buffer.alloc(16);
      await read(magic, centralOffset - 16);
      if (magic.toString('ascii') === 'APK Sig Block 42') throw new Error('이미 서명된 APK는 입력할 수 없습니다.');
    }
    const central = Buffer.alloc(centralSize);
    await read(central, centralOffset);
    let offset = 0;
    for (let index = 0; index < entries; index++) {
      if (offset + 46 > central.length || central.readUInt32LE(offset) !== 0x02014b50) throw new Error('APK ZIP 목록이 손상됐습니다.');
      const nameLength = central.readUInt16LE(offset + 28);
      const extraLength = central.readUInt16LE(offset + 30);
      const commentLength = central.readUInt16LE(offset + 32);
      const next = offset + 46 + nameLength + extraLength + commentLength;
      if (next > central.length) throw new Error('APK ZIP 목록이 손상됐습니다.');
      const name = central.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
      if (/^META-INF\/(?:MANIFEST\.MF|SIG-[^/]+|[^/]+\.(?:SF|RSA|DSA|EC))$/i.test(name)) throw new Error('이미 서명된 APK는 입력할 수 없습니다.');
      offset = next;
    }
    if (offset !== central.length) throw new Error('APK ZIP 목록이 손상됐습니다.');
  } finally { await handle.close(); }
}

function defaultRunner(executables, env) {
  const clean = { ...env };
  for (const key of ENV_KEYS) delete clean[key];
  return (tool, args, signing = false) => {
    const command = tool === 'signer' ? executables.java : executables[tool];
    const prefix = tool === 'signer' ? ['-Duser.language=en', '-Duser.country=US', '-jar', executables.signerJar] : [];
    const childEnv = signing ? { ...clean, KAWAII_ANDROID_STORE_PASSWORD: env.KAWAII_ANDROID_STORE_PASSWORD,
      KAWAII_ANDROID_KEY_PASSWORD: env.KAWAII_ANDROID_KEY_PASSWORD } : clean;
    const result = spawnSync(command, [...prefix, ...args], { encoding: 'utf8', windowsHide: true, env: childEnv, maxBuffer: 4 * 1024 * 1024, timeout: 120000 });
    if (result.error || result.status !== 0) throw new Error(`${tool} 실행 또는 검증에 실패했습니다.`);
    return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  };
}

async function removeOwned(file) {
  try {
    await fs.unlink(file);
  } catch (error) { if (error?.code !== 'ENOENT') throw error; }
}

/** 도구 실행기는 테스트에서만 주입한다. CLI는 명시된 공식 Android SDK 도구를 사용한다. */
export async function signPair(args, env = process.env, test = {}) {
  for (const key of ENV_KEYS) if (typeof env[key] !== 'string' || !env[key]) throw new Error('서명 환경값을 모두 입력해야 합니다.');
  const expected = fingerprint(env.KAWAII_ANDROID_CERT_SHA256);
  if (!path.isAbsolute(env.KAWAII_ANDROID_KEYSTORE)) throw new Error('키 저장소는 절대 경로여야 합니다.');
  const keys = await regularFile(env.KAWAII_ANDROID_KEYSTORE, '키 저장소');
  const protectedRoots = test.protectedRoots ?? await repositoryRoots(ROOT);
  if (protectedRoots.some(root => inside(root, keys))) throw new Error('키 저장소는 저장소 밖에 두어야 합니다.');
  const phone = await regularFile(args.phone, '폰 APK');
  const watch = await regularFile(args.watch, '워치 APK');
  if (phone === watch) throw new Error('폰과 워치에 같은 APK를 지정할 수 없습니다.');
  const buildTools = await fs.realpath(args['build-tools']).catch(() => { throw new Error('Android build-tools 경로를 찾지 못했습니다.'); });
  if (!(await fs.stat(buildTools)).isDirectory()) throw new Error('build-tools는 디렉터리여야 합니다.');
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const executables = {
    zipalign: await regularFile(path.join(buildTools, `zipalign${suffix}`), 'zipalign'),
    aapt: await regularFile(path.join(buildTools, `aapt${suffix}`), 'aapt'),
    signerJar: await regularFile(path.join(buildTools, 'lib', 'apksigner.jar'), 'apksigner'),
    java: await regularFile(args.java, 'Java'),
  };
  const run = test.runner ?? defaultRunner(executables, env);
  const output = path.resolve(args.output);
  const parent = await fs.realpath(path.dirname(output)).catch(() => { throw new Error('출력 폴더의 상위 폴더를 찾지 못했습니다.'); });
  const destination = path.join(parent, path.basename(output));
  const basename = path.basename(output);
  if (!basename || destination === parent || inside(destination, keys) || /^\.kawaii-apk-(?:stage|lock)-/i.test(basename)
    || (process.platform === 'win32' && /[. ]$/.test(basename))) throw new Error('출력 폴더가 올바르지 않습니다.');
  const exists = file => fs.lstat(file).then(() => true, error => { if (error?.code === 'ENOENT') return false; throw error; });
  const lockKey = process.platform === 'win32' ? basename.toLowerCase() : basename;
  const lock = path.join(parent, `.kawaii-apk-lock-${createHash('sha256').update(lockKey).digest('hex')}`);
  try { await fs.mkdir(lock); } catch (error) {
    if (error?.code === 'EEXIST') throw new Error(`같은 출력 폴더의 서명 작업이 진행 중이거나 잠금이 남아 있습니다: ${lock}`);
    throw new Error('서명 작업 잠금을 만들지 못했습니다.');
  }
  let staging;
  let work;
  const staged = ['phone-input.apk', 'watch-input.apk', 'phone-aligned.apk', 'watch-aligned.apk'];
  try {
    if (await exists(destination)) throw new Error('출력 폴더가 이미 있어 덮어쓰지 않았습니다.');
    staging = await fs.mkdtemp(path.join(parent, '.kawaii-apk-stage-'));
    work = path.join(staging, '.work');
    await fs.mkdir(work);
    const input = { phone: path.join(work, staged[0]), watch: path.join(work, staged[1]) };
    await fs.copyFile(phone, input.phone, constants.COPYFILE_EXCL);
    await fs.copyFile(watch, input.watch, constants.COPYFILE_EXCL);
    if (await sha256(input.phone) === await sha256(input.watch)) throw new Error('폰과 워치 APK의 내용이 같습니다.');
    const badges = {};
    for (const role of ['phone', 'watch']) {
      await assertUnsignedApk(input[role]);
      const badge = parseBadging(await run('aapt', ['dump', 'badging', input[role]]));
      if (badge.id !== APP_ID || badge.watch !== (role === 'watch')) throw new Error('APK의 패키지 또는 폰·워치 구분이 일치하지 않습니다.');
      badges[role] = badge;
    }
    for (const role of ['phone', 'watch']) {
      const aligned = path.join(work, `${role}-aligned.apk`);
      const signed = path.join(staging, NAMES[role]);
      await run('zipalign', ['-P', '16', '-f', '4', input[role], aligned]);
      await run('signer', ['sign', '--ks', keys, '--ks-key-alias', env.KAWAII_ANDROID_KEY_ALIAS,
        '--ks-pass', 'env:KAWAII_ANDROID_STORE_PASSWORD', '--key-pass', 'env:KAWAII_ANDROID_KEY_PASSWORD',
        '--v4-signing-enabled', 'false', '--out', signed, aligned], true);
      const outputCert = verifiedFingerprint(await run('signer', ['verify', '--verbose', '--print-certs', signed]));
      if (outputCert !== expected) throw new Error('APK 인증서가 지정한 SHA-256 지문과 다릅니다.');
      await run('zipalign', ['-c', '-P', '16', '4', signed]);
      const badge = parseBadging(await run('aapt', ['dump', 'badging', signed]));
      if (badge.id !== APP_ID || badge.watch !== (role === 'watch') || badge.versionCode !== badges[role].versionCode) {
        throw new Error('서명한 APK의 패키지, 버전 또는 폰·워치 구분이 일치하지 않습니다.');
      }
    }
    const phoneHash = await sha256(path.join(staging, NAMES.phone));
    const watchHash = await sha256(path.join(staging, NAMES.watch));
    const sums = `${phoneHash}  ${NAMES.phone}\n${watchHash}  ${NAMES.watch}\n`;
    const sumsFile = path.join(staging, NAMES.sums);
    await fs.writeFile(sumsFile, sums, { flag: 'wx' });
    for (const name of staged) await removeOwned(path.join(work, name));
    await fs.rmdir(work);
    const contents = (await fs.readdir(staging)).sort();
    if (JSON.stringify(contents) !== JSON.stringify([NAMES.sums, NAMES.phone, NAMES.watch].sort())) throw new Error('임시 결과에 예상하지 않은 파일이 있습니다.');
    if (await exists(destination)) throw new Error('출력 폴더가 이미 있어 덮어쓰지 않았습니다.');
    await fs.rename(staging, destination);
    staging = undefined;
    return { output: destination, certificate: expected };
  } catch (error) {
    if (staging) {
      if (work) {
        for (const name of staged) await removeOwned(path.join(work, name)).catch(() => undefined);
        await fs.rmdir(work).catch(() => undefined);
      }
      for (const name of [NAMES.phone, NAMES.watch, NAMES.sums]) await removeOwned(path.join(staging, name)).catch(() => undefined);
      await fs.rmdir(staging).catch(() => undefined);
    }
    if (await exists(destination)) throw new Error('출력 폴더가 이미 있어 덮어쓰지 않았습니다.');
    throw error;
  } finally {
    try { await fs.rmdir(lock); } catch (error) {
      if (error?.code !== 'ENOENT') {
        try { process.stderr.write('서명 작업 잠금을 정리하지 못했습니다.\n'); } catch { /* 원래 결과를 보존한다. */ }
      }
    }
  }
}

async function main() {
  try {
    const result = await signPair(parseArgs(process.argv.slice(2)));
    process.stdout.write(`서명과 검증 완료: ${result.output}\n인증서 SHA-256: ${result.certificate}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : '서명과 검증에 실패했습니다.'}\n`);
    process.exitCode = 1;
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main();
