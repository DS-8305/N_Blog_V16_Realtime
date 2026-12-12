import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { detectImageExt, exportLocalPost, sanitizeFolderName } from '../src/editorial/export.js';
import { atomicJson, fingerprint } from '../src/state/files.js';
import { fixture } from './helpers.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});

describe('post:export local manual-input bundle', () => {
  it('sanitizes Windows-illegal characters while keeping readable titles', () => {
    expect(sanitizeFolderName('15년 남대문 지키며 CNN도 거절하더니.. 첫 라방에 30만명 모은 상인')).toBe(
      '15년 남대문 지키며 CNN도 거절하더니.. 첫 라방에 30만명 모은 상인',
    );
    expect(sanitizeFolderName('"사지 마?" <테스트>: 파일/이름*끝...')).toBe(
      '사지 마 테스트 파일 이름 끝',
    );
    expect(sanitizeFolderName('CON', 'fallback-job')).toBe('fallback-job');
    expect(sanitizeFolderName('   ...  ', 'fallback-job')).toBe('fallback-job');
  });

  it('detects image extension from binary headers', () => {
    expect(detectImageExt(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      '.png',
    );
    expect(detectImageExt(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('.jpg');
    expect(detectImageExt(Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary'))).toBe('.webp');
  });

  it('exports titled folder with post.txt and sequentially named images', async () => {
    const f = await fixture();
    roots.push(f.root);
    f.post.conclusion = [
      '한 줄 정리: 핵심 소식을 요약했어요.',
      '여러분은 어떻게 생각하시나요?',
      '함께 보기 좋은 이슈',
    ];
    await atomicJson(join(f.job, 'post.json'), f.post);
    const manifest = JSON.parse(await readFile(join(f.job, 'assets.json'), 'utf8'));
    manifest.planFingerprint = fingerprint({ request: f.request, post: f.post });
    await atomicJson(join(f.job, 'assets.json'), manifest);

    const outRoot = join(f.root, 'manual-exports');

    const result = await exportLocalPost(f.job, f.config, { outRoot });
    expect(result.status).toBe('exported');
    expect(result.imageCount).toBe(12);
    expect(result.reviewed).toBe(false);
    expect(result.exportDir).toBe(join(outRoot, sanitizeFolderName(f.post.title)));

    const files = (await readdir(result.exportDir)).sort();
    expect(files).toContain('post.txt');
    expect(files).toContain('image_01.png');
    expect(files).toContain('image_12.png');
    expect(files.filter((name) => name.startsWith('image_'))).toHaveLength(12);

    const text = await readFile(result.textFile, 'utf8');
    expect(text).toContain(`[제목]\n${f.post.title}`);
    expect(text).toContain(`> ${f.post.sections[0].heading}`);
    expect(text).toContain('[image_01.png]');
    expect(text).toContain('[image_12.png]');
    expect(text).toContain('> 함께 보기 좋은 이슈');
    expect(text).toContain('https://blog.naver.com/my_income/224468065492');
    expect(text).toContain(`사진 출처 : ${f.post.photoSources.join(', ')}`);
    expect(text).toContain('[제목 후보]');
    expect(text).toContain('[이미지 출처 URL]');
    expect(text).toContain(`image_01.png (${f.research.sources[0].publisher})`);
  });

  it('runs post:export from the built CLI with --out', async () => {
    const build = spawnSync(process.execPath, ['build.mjs'], { encoding: 'utf8' });
    expect(build.status, build.stderr).toBe(0);

    const f = await fixture();
    roots.push(f.root);
    const outRoot = join(f.root, 'cli-exports');
    const cli = resolve('dist/cli.js');
    const r = spawnSync(process.execPath, [cli, 'post:export', '--job', f.job, '--out', outRoot], {
      cwd: f.root,
      encoding: 'utf8',
    });
    expect(r.status, r.stderr).toBe(0);
    const data = JSON.parse(r.stdout);
    expect(data.status).toBe('exported');
    expect(data.imageCount).toBe(12);
    expect(data.textFile).toBe(join(outRoot, sanitizeFolderName(f.post.title), 'post.txt'));
  });
});
