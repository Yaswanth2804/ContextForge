import { BadRequestException } from '@nestjs/common';
import { extname, basename } from 'path';
import * as unzipper from 'unzipper';

const types: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.zip': 'application/zip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const invalid = () => new BadRequestException('Invalid, unsupported or oversized upload');

export async function inspectUpload(
  name: string,
  data: Buffer,
  budget = { left: 100 * 1024 * 1024 },
  nested = false,
) {
  const ext = extname(name).toLowerCase();
  const type = types[ext];
  if (!type || !data.length || /[\\/:\x00-\x1f]/.test(name)) throw invalid();
  const head = data.subarray(0, 12).toString('hex');
  try {
    switch (type) {
      case 'application/pdf':
        if (!head.startsWith('255044462d')) throw invalid();
        break;
      case 'image/png':
        if (!head.startsWith('89504e470d0a1a0a')) throw invalid();
        break;
      case 'image/jpeg':
        if (!head.startsWith('ffd8ff')) throw invalid();
        break;
      case 'image/webp':
        if (!/^52494646.{8}57454250/.test(head)) throw invalid();
        break;
      case types['.docx']:
      case 'application/zip': {
        const docx = ext === '.docx';
        if ((!docx && nested) || !head.startsWith('504b0304')) throw invalid();
        const end = data.lastIndexOf(Buffer.from('504b0506', 'hex'));
        const max = docx ? 500 : 100;
        if (end < 0 || data.readUInt16LE(end + 10) > max || data.readUInt32LE(end + 12) > 1024 * 1024)
          throw invalid();
        const archive = await unzipper.Open.buffer(data);
        if (archive.files.length > max) throw invalid();
        const files: { originalname: string; buffer: Buffer; mimetype: string }[] = [];
        const seen = new Set<string>();
        for (const entry of archive.files) {
          const path = entry.path;
          if (
            /^[\/]|[\\:\x00-\x1f]/.test(path) ||
            path.split('/').includes('..') ||
            path.length > 512 ||
            seen.has(path) ||
            entry.flags & 1 ||
            ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000
          )
            throw invalid();
          seen.add(path);
          if (entry.type !== 'File') continue;
          const limit = Math.min(50 * 1024 * 1024, budget.left);
          if (
            entry.uncompressedSize > limit ||
            entry.uncompressedSize > 200 * Math.max(1, entry.compressedSize)
          )
            throw invalid();
          if (!docx && !types[extname(path).toLowerCase()]) continue;
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of entry.stream()) {
            size += chunk.length;
            if (size > limit || size > entry.uncompressedSize) throw invalid();
            if (!docx) chunks.push(chunk);
          }
          if (size !== entry.uncompressedSize) throw invalid();
          budget.left -= size;
          if (!docx) {
            const buffer = Buffer.concat(chunks);
            const originalname = basename(path);
            const mimetype = (await inspectUpload(originalname, buffer, budget, true)).type;
            files.push({ originalname, buffer, mimetype });
          }
        }
        if (docx && (!seen.has('word/document.xml') || !seen.has('[Content_Types].xml')))
          throw invalid();
        if (!docx && !files.length) throw invalid();
        return { type, files };
      }
      default: {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
        if (text.includes('\0')) throw invalid();
        if (ext === '.json') JSON.parse(text);
      }
    }
    return { type, files: [] };
  } catch {
    throw invalid();
  }
}
