import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MOBILE_SHARED_ENTRIES } from '../src/shared-modules';

// 이 파일은 apps/mobile/test에 있으므로 저장소 루트는 세 단계 위다.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const sharedRoot = resolve(repoRoot, 'src/shared');

// `import ... from '...'`, `export ... from '...'`, `import type ... from '...'`의 지정자를 잡는다.
const FROM_PATTERN = /\b(?:import|export)\s+(?:type\s+)?[^'"`;]*?\bfrom\s+['"]([^'"]+)['"]/g;
// 부수 효과만 있는 `import '...'`도 같은 경계로 본다.
const SIDE_EFFECT_PATTERN = /\bimport\s+['"]([^'"]+)['"]/g;
const GLOBAL_PATTERN = /\b(?:window|document|process)\.|\brequire\(/g;

interface SharedGraph {
  files: string[];
  importViolations: string[];
  globalViolations: string[];
}

function toRepoPath(file: string): string {
  return relative(repoRoot, file).split(sep).join('/');
}

function isInsideSharedRoot(target: string): boolean {
  const rel = relative(sharedRoot, target);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function specifiersOf(source: string): string[] {
  const found: string[] = [];
  for (const pattern of [FROM_PATTERN, SIDE_EFFECT_PATTERN]) {
    for (const match of source.matchAll(pattern)) {
      found.push(match[1]);
    }
  }
  return found;
}

// MOBILE_SHARED_ENTRIES에서 시작해 상대 import를 따라 방문한 모든 src/shared 파일을 모은다.
function walkSharedGraph(): SharedGraph {
  const graph: SharedGraph = { files: [], importViolations: [], globalViolations: [] };
  const queue = MOBILE_SHARED_ENTRIES.map((name) => resolve(sharedRoot, `${name}.ts`));
  const visited = new Set<string>();

  for (let i = 0; i < queue.length; i++) {
    const file = queue[i];
    if (visited.has(file)) continue;
    visited.add(file);
    const rel = toRepoPath(file);
    graph.files.push(rel);

    if (!existsSync(file)) {
      graph.importViolations.push(`${rel}: 파일이 없다`);
      continue;
    }

    const source = readFileSync(file, 'utf8');
    for (const spec of specifiersOf(source)) {
      if (!spec.startsWith('./')) {
        graph.importViolations.push(`${rel}: '${spec}' (상대 경로가 아니다)`);
        continue;
      }
      const target = resolve(dirname(file), `${spec}.ts`);
      if (!isInsideSharedRoot(target)) {
        graph.importViolations.push(`${rel}: '${spec}' (src/shared 밖을 가리킨다)`);
        continue;
      }
      queue.push(target);
    }

    for (const match of source.matchAll(GLOBAL_PATTERN)) {
      graph.globalViolations.push(`${rel}: '${match[0]}'`);
    }
  }

  return graph;
}

describe('모바일이 재사용하는 src/shared 모듈 경계', () => {
  it('모바일이 쓰는 src/shared 모듈은 src/shared 밖을 import하지 않는다', () => {
    const graph = walkSharedGraph();

    expect(graph.files.length).toBeGreaterThanOrEqual(MOBILE_SHARED_ENTRIES.length);
    expect(graph.importViolations).toEqual([]);
  });

  it('모바일이 쓰는 src/shared 모듈은 DOM·Node 전역을 쓰지 않는다', () => {
    const graph = walkSharedGraph();

    expect(graph.files.length).toBeGreaterThanOrEqual(MOBILE_SHARED_ENTRIES.length);
    expect(graph.globalViolations).toEqual([]);
  });
});
