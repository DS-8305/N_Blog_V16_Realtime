import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Config } from '../domain/types.js';
import type { ResearchValidationOptions } from '../domain/validation.js';
import { optionalJson, safeFile } from '../state/files.js';
import {
  conclusionWithRelatedLinks,
  draftBasis,
  photoSourceLine,
  relatedHeading,
} from './bundle.js';
import { bodyLength } from './post.js';

const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

export function sanitizeFolderName(title: string, fallback = 'exported-post'): string {
  const cleaned = title
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 120)
    .trim()
    .replace(/[. ]+$/g, '');
  if (!cleaned || WINDOWS_RESERVED_NAME.test(cleaned)) return fallback;
  return cleaned;
}

export function detectImageExt(bytes: Buffer): '.png' | '.jpg' | '.webp' {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return '.png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return '.jpg';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return '.webp';
  }
  return '.png';
}

export interface ExportedImageEntry {
  slotId: string;
  fileName: string;
  publisher: string;
  sourceUrl: string;
  originUrl: string;
}

export interface LocalExportResult {
  status: 'exported';
  exportDir: string;
  textFile: string;
  title: string;
  fingerprint: string;
  reviewed: boolean;
  bodyLength: number;
  imageCount: number;
  images: ExportedImageEntry[];
}

export async function exportLocalPost(
  job: string,
  config: Config,
  options: { outRoot?: string } & ResearchValidationOptions = {},
): Promise<LocalExportResult> {
  const basis = await draftBasis(job, {
    checkFreshness: options.checkFreshness,
  });
  const review = await optionalJson<{ fingerprint?: string }>(await safeFile(job, 'review.json'));
  const reviewed = review?.fingerprint === basis.fingerprint;

  const baseDir = resolve(options.outRoot ?? config.workspaceRoot);
  const folderName = sanitizeFolderName(basis.post.title, basis.request.jobId);
  const exportDir = join(baseDir, folderName);
  await mkdir(exportDir, { recursive: true });

  const sourceById = new Map(basis.research.sources.map((s) => [s.sourceId, s]));
  const sourceByUrl = new Map(basis.research.sources.map((s) => [s.url, s]));
  const assetBySlot = new Map(basis.assets.map((a) => [a.slotId, a]));

  const exportedImages: ExportedImageEntry[] = [];
  const fileNameBySlot = new Map<string, string>();
  let imageIndex = 0;

  for (const section of basis.post.sections) {
    for (const plan of section.images) {
      imageIndex += 1;
      const asset = assetBySlot.get(plan.slotId);
      if (!asset) throw Error('export_asset_missing:' + plan.slotId);
      const bytes = await readFile(await safeFile(job, asset.relativePath));
      const ext = detectImageExt(bytes);
      const fileName = `image_${String(imageIndex).padStart(2, '0')}${ext}`;
      await writeFile(join(exportDir, fileName), bytes);
      fileNameBySlot.set(plan.slotId, fileName);

      const source =
        (plan.sourceId ? sourceById.get(plan.sourceId) : undefined) ??
        sourceByUrl.get(asset.sourceUrl);
      exportedImages.push({
        slotId: plan.slotId,
        fileName,
        publisher: source?.publisher ?? '',
        sourceUrl: asset.sourceUrl,
        originUrl: plan.originUrl ?? asset.originalUrl ?? asset.sourceUrl,
      });
    }
  }

  const bodyBlocks: string[] = [...basis.post.intro];
  for (const section of basis.post.sections) {
    bodyBlocks.push(`> ${section.heading}`);
    for (const [index, plan] of section.images.entries()) {
      const fileName = fileNameBySlot.get(plan.slotId)!;
      bodyBlocks.push(`[${fileName}]`);
      bodyBlocks.push(section.paragraphs[index]);
    }
  }

  for (const line of conclusionWithRelatedLinks(basis.post.conclusion)) {
    if (line === '함께 보기 좋은 이슈' || relatedHeading.test(line.trim())) {
      bodyBlocks.push('> 함께 보기 좋은 이슈');
    } else {
      bodyBlocks.push(line);
    }
  }

  const sourceLine = photoSourceLine(basis.post);
  if (sourceLine) bodyBlocks.push(sourceLine);

  bodyBlocks.push(basis.post.tags.map((t) => `#${t}`).join(' '));

  const sections: string[] = [
    `[제목]\n${basis.post.title}`,
    `[본문]\n${bodyBlocks.join('\n\n')}`,
  ];

  if (basis.post.titleCandidates && basis.post.titleCandidates.length) {
    sections.push(
      `[제목 후보]\n${basis.post.titleCandidates.map((t, i) => `${i + 1}. ${t}`).join('\n')}`,
    );
  }

  sections.push(
    `[이미지 출처 URL]\n${exportedImages
      .map((img) => {
        const header = img.publisher ? `${img.fileName} (${img.publisher})` : img.fileName;
        return `${header}\n- 이미지: ${img.originUrl}\n- 출처: ${img.sourceUrl}`;
      })
      .join('\n')}`,
  );

  const textFile = join(exportDir, 'post.txt');
  await writeFile(textFile, sections.join('\n\n') + '\n', 'utf8');

  return {
    status: 'exported',
    exportDir,
    textFile,
    title: basis.post.title,
    fingerprint: basis.fingerprint,
    reviewed,
    bodyLength: bodyLength(basis.post),
    imageCount: exportedImages.length,
    images: exportedImages,
  };
}
