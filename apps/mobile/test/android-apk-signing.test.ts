import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path, { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Runner = (tool: string, args: string[], signing?: boolean) => Promise<string>;
type Signer = {
  parseArgs(args: string[]): Record<string, string>;
  parseBadging(text: string): { id: string; watch: boolean; versionCode: number };
  verifiedFingerprint(text: string): string;
  assertUnsignedApk(file: string): Promise<void>;
  signPair(args: Record<string, string>, env: Record<string, string>, test?: { runner?: Runner; protectedRoots?: string[] }): Promise<{ output: string; certificate: string }>;
};
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const modulePath = resolve(mobileRoot, 'scripts/sign-android-apks.mjs');
const { parseArgs, parseBadging, verifiedFingerprint, assertUnsignedApk, signPair } = await import(modulePath) as Signer;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const cert = 'ab'.repeat(32);
const certText = `Number of signers: 1\nSigner #1 certificate SHA-256 digest: ${cert}\n`;
const badge = (watch: boolean) => `package: name='dev.earlydreamer.kawaiihermes' versionCode='1'\n${watch ? "  uses-feature: name='android.hardware.type.watch'\n" : ''}`;

/** 실제 파일 시스템과 배타적 생성 경로를 쓰되 Android 도구의 결과만 대체한다. */
function zip(entries: string[], signingBlock = false): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(name.length, 26);
    local.push(header, name);
    const record = Buffer.alloc(46); record.writeUInt32LE(0x02014b50, 0); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6);
    record.writeUInt16LE(name.length, 28); record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += header.length + name.length;
  }
  const block = signingBlock ? Buffer.from('APK Sig Block 42') : Buffer.alloc(0);
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset + block.length, 16);
  return Buffer.concat([...local, block, directory, end]);
}

let temporary = '';
let testRoot = '';
let args: Record<string, string>;
let env: Record<string, string>;
let calls: { tool: string; args: string[]; signing: boolean }[];
let runner: Runner;

beforeEach(async () => {
  const parent = path.join(mobileRoot, '.cache', 'apk-signing-tests');
  await fs.mkdir(parent, { recursive: true });
  testRoot = await fs.realpath(parent);
  temporary = await fs.mkdtemp(path.join(testRoot, 'case-'));
  const tools = path.join(temporary, 'build-tools');
  await fs.mkdir(path.join(tools, 'lib'), { recursive: true });
  const suffix = process.platform === 'win32' ? '.exe' : '';
  for (const file of [`aapt${suffix}`, `zipalign${suffix}`, 'lib/apksigner.jar']) await fs.writeFile(path.join(tools, file), 'fake tool');
  const java = path.join(temporary, `java${suffix}`); await fs.writeFile(java, 'fake java');
  const phone = path.join(temporary, 'input-phone.apk'); const watch = path.join(temporary, 'input-watch.apk');
  await fs.writeFile(phone, zip(['role-phone'])); await fs.writeFile(watch, zip(['role-watch']));
  const keystore = path.join(temporary, 'external-test-key.jks'); await fs.writeFile(keystore, 'not a real key');
  args = { phone, watch, 'build-tools': tools, java, output: path.join(temporary, 'result') };
  env = { KAWAII_ANDROID_KEYSTORE: keystore, KAWAII_ANDROID_KEY_ALIAS: 'test-alias', KAWAII_ANDROID_STORE_PASSWORD: 'store-secret',
    KAWAII_ANDROID_KEY_PASSWORD: 'key-secret', KAWAII_ANDROID_CERT_SHA256: cert };
  calls = [];
  runner = async (tool, command, signing = false) => {
    calls.push({ tool, args: command, signing });
    if (tool === 'aapt') return badge((await fs.readFile(command[2])).includes(Buffer.from('role-watch')));
    if (tool === 'zipalign' && !command.includes('-c')) await fs.copyFile(command.at(-2)!, command.at(-1)!);
    if (tool === 'signer' && command[0] === 'sign') await fs.copyFile(command.at(-1)!, command[command.indexOf('--out') + 1]);
    if (tool === 'signer' && command[0] === 'verify') return certText;
    return '';
  };
});

afterEach(async () => {
  if (!temporary) return;
  const target = await fs.realpath(temporary);
  if (!target.startsWith(testRoot + path.sep)) throw new Error('테스트 정리 경계가 잘못됐습니다.');
  await fs.rm(target, { recursive: true, force: true });
});

describe('Android APK 쌍 서명 도구', () => {
  it('필수 경로는 각각 한 번만 절대 경로로 받는다', () => {
    const valid = ['--phone', args.phone, '--watch', args.watch, '--build-tools', args['build-tools'], '--java', args.java, '--output', args.output];
    expect(parseArgs(valid)).toEqual(args);
    expect(() => parseArgs(valid.slice(0, -2))).toThrow('모두 지정');
    expect(() => parseArgs([...valid, '--phone', args.phone])).toThrow('한 번');
    expect(() => parseArgs(['--phone', 'relative', ...valid.slice(2)])).toThrow('절대 경로');
  });

  it('APK 매니페스트와 서명자의 공개 지문을 엄격히 읽는다', () => {
    expect(parseBadging(badge(true))).toEqual({ id: 'dev.earlydreamer.kawaiihermes', watch: true, versionCode: 1 });
    expect(parseBadging("package: name='dev.earlydreamer.kawaiihermes' versionCode='1'\nuses-feature:'android.hardware.type.watch'\n").watch).toBe(true);
    expect(parseBadging(`${badge(false)}  uses-feature-not-required: name='android.hardware.type.watch'\n`).watch).toBe(false);
    expect(parseBadging(`${badge(false)}  uses-feature: name='android.hardware.type.watchful'\n`).watch).toBe(false);
    expect(verifiedFingerprint(certText)).toBe(cert);
    expect(() => verifiedFingerprint(`${certText}Signer #2 certificate SHA-256 digest: ${cert}\n`)).toThrow('하나로');
    expect(() => parseBadging('not a manifest')).toThrow('패키지');
    expect(() => parseBadging("package: name='dev.earlydreamer.kawaiihermes' versionCode='0'\n")).toThrow('versionCode');
    expect(() => parseBadging(`${badge(false)}application-debuggable\n`)).toThrow('디버그 가능');
  });

  it('SDK 36과 37의 단일 서명자 인증서 지문을 읽고 중복·변조된 출력은 거절한다', () => {
    const sdk37 = `Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true\nVerified using v3 scheme (APK Signature Scheme v3): true\nNumber of signers: 1\nV3.0 Signer: certificate SHA-256 digest: ${cert}\n`;
    expect(verifiedFingerprint(sdk37)).toBe(cert);
    expect(verifiedFingerprint(`Number of signers: 1\r\nV2 Signer: certificate SHA-256 digest: ${cert.toUpperCase()}\r\n`)).toBe(cert);
    expect(() => verifiedFingerprint(sdk37.replace('Number of signers: 1\n', ''))).toThrow('하나로');
    expect(() => verifiedFingerprint(sdk37.replace('Number of signers: 1', 'Number of signers: 2'))).toThrow('하나로');
    expect(() => verifiedFingerprint(`${sdk37}Number of signers: 1\n`)).toThrow('하나로');
    expect(() => verifiedFingerprint(`${sdk37}V2 Signer: certificate SHA-256 digest: ${cert}\n`)).toThrow('하나로');
    expect(() => verifiedFingerprint(`${sdk37}V3.1 Signer: certificate SHA-256 digest: ${'ff'.repeat(32)}\n`)).toThrow('하나로');
    expect(() => verifiedFingerprint(sdk37.replace('V3.0 Signer:', 'Unknown Signer:'))).toThrow('하나로');
    expect(() => verifiedFingerprint(sdk37.replace(cert, 'abc'))).toThrow('형식');
  });

  it('쌍을 검증한 뒤 새 폴더에 서명 APK 둘과 SHA 목록만 남긴다', async () => {
    const originalPhone = await fs.readFile(args.phone);
    const result = await signPair(args, env, { runner, protectedRoots: [] });
    expect(result.certificate).toBe(cert);
    expect((await fs.readdir(args.output)).sort()).toEqual(['SHA256SUMS.txt', 'kawaii-hermes-phone.apk', 'kawaii-hermes-watch.apk']);
    expect(await fs.readFile(args.phone)).toEqual(originalPhone);
    expect(await fs.readFile(path.join(args.output, 'SHA256SUMS.txt'), 'utf8')).toContain(`${hash(originalPhone)}  kawaii-hermes-phone.apk`);
    expect(calls.filter(call => call.tool === 'signer' && call.args[0] === 'verify')).toHaveLength(2);
    for (const call of calls.filter(call => call.signing)) {
      expect(call.args).toContain('env:KAWAII_ANDROID_STORE_PASSWORD');
      expect(call.args).toContain('env:KAWAII_ANDROID_KEY_PASSWORD');
      expect(call.args.join(' ')).not.toContain('store-secret');
      expect(call.args.join(' ')).not.toContain('key-secret');
    }
  });

  it('SDK 37 형식에서도 두 APK의 지문을 비교하고 하나라도 다르면 내보내지 않는다', async () => {
    const sdk37 = (mismatch: boolean): Runner => async (tool, command, signing) => {
      const result = await runner(tool, command, signing);
      if (tool !== 'signer' || command[0] !== 'verify') return result;
      const digest = mismatch && command.at(-1)!.endsWith('kawaii-hermes-watch.apk') ? 'ff'.repeat(32) : cert;
      return `Number of signers: 1\nV3.0 Signer: certificate SHA-256 digest: ${digest}\n`;
    };
    await signPair(args, env, { runner: sdk37(false), protectedRoots: [] });
    expect(await fs.readdir(args.output)).toHaveLength(3);
    const rejected = `${args.output}-mismatch`;
    await expect(signPair({ ...args, output: rejected }, env, { runner: sdk37(true), protectedRoots: [] })).rejects.toThrow('지문');
    expect(await fs.stat(rejected).catch(() => null)).toBeNull();
  });

  it('기존 출력 폴더는 건드리지 않는다', async () => {
    await fs.mkdir(args.output); await fs.writeFile(path.join(args.output, 'keep.txt'), 'existing');
    await expect(signPair(args, env, { runner, protectedRoots: [] })).rejects.toThrow('이미 있어');
    expect(await fs.readFile(path.join(args.output, 'keep.txt'), 'utf8')).toBe('existing');
    expect((await fs.readdir(temporary)).filter(name => name.startsWith('.kawaii-apk-lock-'))).toEqual([]);
  });

  it('동일 출력의 동시 작업은 잠금으로 거절하고 첫 작업은 완성한다', async () => {
    let signalEntered!: () => void;
    let release!: () => void;
    const entered = new Promise<void>(resolve => { signalEntered = resolve; });
    const waiting = new Promise<void>(resolve => { release = resolve; });
    let blocked = false;
    const slow: Runner = async (tool, command, signing) => {
      if (tool === 'aapt' && !blocked) {
        blocked = true;
        signalEntered();
        await waiting;
      }
      return runner(tool, command, signing);
    };
    const first = signPair(args, env, { runner: slow, protectedRoots: [] });
    try {
      await entered;
      const output = process.platform === 'win32' ? path.join(temporary, 'RESULT') : args.output;
      await expect(signPair({ ...args, output }, env, { runner, protectedRoots: [] })).rejects.toThrow('잠금');
    } finally { release(); }
    await first;
    expect((await fs.readdir(args.output)).sort()).toEqual(['SHA256SUMS.txt', 'kawaii-hermes-phone.apk', 'kawaii-hermes-watch.apk']);
    expect((await fs.readdir(temporary)).filter(name => name.startsWith('.kawaii-apk-lock-'))).toEqual([]);
  });

  it('잠금 정리 실패는 게시 결과나 원래 오류를 가리지 않고 남의 파일을 지우지 않는다', async () => {
    const log = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const causeCleanupFailure = (fail: boolean): Runner => {
      let done = false;
      return async (tool, command, signing) => {
        if (tool === 'aapt' && !done) {
          done = true;
          const lockName = (await fs.readdir(temporary)).find(name => name.startsWith('.kawaii-apk-lock-'))!;
          await fs.writeFile(path.join(temporary, lockName, 'keep.txt'), 'other');
          if (fail) throw new Error('원래 검증 오류');
        }
        return runner(tool, command, signing);
      };
    };
    try {
      const result = await signPair(args, env, { runner: causeCleanupFailure(false), protectedRoots: [] });
      expect(result.output).toBe(args.output);
      const firstLock = (await fs.readdir(temporary)).find(name => name.startsWith('.kawaii-apk-lock-'))!;
      expect(await fs.readFile(path.join(temporary, firstLock, 'keep.txt'), 'utf8')).toBe('other');
      await fs.unlink(path.join(temporary, firstLock, 'keep.txt'));
      await fs.rmdir(path.join(temporary, firstLock));
      await expect(signPair({ ...args, output: `${args.output}-failure` }, env, { runner: causeCleanupFailure(true), protectedRoots: [] })).rejects.toThrow('원래 검증 오류');
      const secondLock = (await fs.readdir(temporary)).find(name => name.startsWith('.kawaii-apk-lock-'))!;
      expect(await fs.readFile(path.join(temporary, secondLock, 'keep.txt'), 'utf8')).toBe('other');
      expect(log).toHaveBeenCalledTimes(2);
      expect(log).toHaveBeenCalledWith('서명 작업 잠금을 정리하지 못했습니다.\n');
    } finally { log.mockRestore(); }
  });

  it('누락 환경값·저장소 안의 키·같은 APK를 거절한다', async () => {
    await expect(signPair(args, { ...env, KAWAII_ANDROID_KEY_PASSWORD: '' }, { runner, protectedRoots: [] })).rejects.toThrow('환경값');
    await expect(signPair(args, env, { runner, protectedRoots: [temporary] })).rejects.toThrow('저장소 밖');
    await expect(signPair({ ...args, watch: args.phone }, env, { runner, protectedRoots: [] })).rejects.toThrow('같은 APK');
    expect(await fs.stat(args.output).catch(() => null)).toBeNull();
  });

  it('폰과 워치의 위치가 바뀌거나 내용이 같으면 서명 전에 실패한다', async () => {
    await expect(signPair({ ...args, phone: args.watch, watch: args.phone }, env, { runner, protectedRoots: [] })).rejects.toThrow('폰·워치');
    await fs.copyFile(args.phone, args.watch);
    await expect(signPair(args, env, { runner, protectedRoots: [] })).rejects.toThrow('내용이 같습니다');
    expect(calls.some(call => call.signing)).toBe(false);
    expect(await fs.stat(args.output).catch(() => null)).toBeNull();
  });

  it('손상된 파일과 기존 v1·v2 서명 흔적을 거절한다', async () => {
    await fs.writeFile(args.phone, 'broken');
    await expect(assertUnsignedApk(args.phone)).rejects.toThrow('ZIP');
    await fs.writeFile(args.phone, zip(['role-phone', 'META-INF/CERT.SF']));
    await expect(assertUnsignedApk(args.phone)).rejects.toThrow('이미 서명');
    await fs.writeFile(args.phone, zip(['role-phone', 'META-INF/SIG-CUSTOM']));
    await expect(assertUnsignedApk(args.phone)).rejects.toThrow('이미 서명');
    await fs.writeFile(args.phone, zip(['role-phone'], true));
    await expect(assertUnsignedApk(args.phone)).rejects.toThrow('이미 서명');
  });

  it('예상과 다른 인증서나 최종 재검증 실패는 결과를 남기지 않는다', async () => {
    await expect(signPair(args, { ...env, KAWAII_ANDROID_CERT_SHA256: 'ff'.repeat(32) }, { runner, protectedRoots: [] })).rejects.toThrow('지문');
    expect(await fs.stat(args.output).catch(() => null)).toBeNull();
    let verified = 0;
    const failing: Runner = async (tool, command, signing) => {
      if (tool === 'signer' && command[0] === 'verify' && ++verified === 2) throw new Error('재검증 실패');
      return runner(tool, command, signing);
    };
    await expect(signPair(args, env, { runner: failing, protectedRoots: [] })).rejects.toThrow('재검증 실패');
    expect(await fs.stat(args.output).catch(() => null)).toBeNull();
    expect((await fs.readdir(temporary)).filter(name => name.startsWith('.kawaii-apk-lock-'))).toEqual([]);
  });
  it('검증 중에 다른 작업이 출력 폴더를 만들면 덮지 않고 임시 결과만 정리한다', async () => {
    const racing: Runner = async (tool, command, signing) => {
      const result = await runner(tool, command, signing);
      if (tool === 'signer' && command[0] === 'verify' && command.at(-1)!.endsWith('kawaii-hermes-watch.apk')) {
        await fs.mkdir(args.output); await fs.writeFile(path.join(args.output, 'keep.txt'), 'other');
      }
      return result;
    };
    await expect(signPair(args, env, { runner: racing, protectedRoots: [] })).rejects.toThrow('이미 있어');
    expect(await fs.readFile(path.join(args.output, 'keep.txt'), 'utf8')).toBe('other');
    expect((await fs.readdir(temporary)).filter(name => name.startsWith('.kawaii-apk-stage-'))).toEqual([]);
  });
  it('입력이나 서명 뒤 APK가 debuggable이면 결과를 내보내지 않는다', async () => {
    const inputDebug: Runner = async (tool, command, signing) => tool === 'aapt' ? `${badge(false)}application-debuggable\n` : runner(tool, command, signing);
    await expect(signPair(args, env, { runner: inputDebug, protectedRoots: [] })).rejects.toThrow('디버그 가능');
    const signedDebug: Runner = async (tool, command, signing) => {
      const result = await runner(tool, command, signing);
      return tool === 'aapt' && command[2].endsWith('kawaii-hermes-phone.apk') ? `${result}application-debuggable\n` : result;
    };
    await expect(signPair(args, env, { runner: signedDebug, protectedRoots: [] })).rejects.toThrow('디버그 가능');
    expect(await fs.stat(args.output).catch(() => null)).toBeNull();
  });
  it('서명 뒤 versionCode가 바뀌면 결과를 내보내지 않는다', async () => {
    const changed: Runner = async (tool, command, signing) => {
      const result = await runner(tool, command, signing);
      return tool === 'aapt' && command[2].endsWith('kawaii-hermes-phone.apk') ? result.replace("versionCode='1'", "versionCode='2'") : result;
    };
    await expect(signPair(args, env, { runner: changed, protectedRoots: [] })).rejects.toThrow('버전');
    expect(await fs.stat(args.output).catch(() => null)).toBeNull();
  });
  it('키 저장소 파일 확인 오류에 입력 경로가 드러나지 않는다', async () => {
    const missing = path.join(temporary, 'private-path-secret.jks');
    await expect(signPair(args, { ...env, KAWAII_ANDROID_KEYSTORE: missing }, { runner, protectedRoots: [] }))
      .rejects.toThrow(/^키 저장소 파일을 확인하지 못했습니다\.$/);
  });
});
