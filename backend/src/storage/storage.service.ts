import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import * as mime from 'mime-types';

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly storageType: string;
  private readonly uploadDir: string;

  constructor(private readonly config: ConfigService) {
    this.storageType = config.get('STORAGE_TYPE', 'local');
    this.uploadDir = config.get('UPLOAD_DIR', './uploads');
    this.ensureUploadDir();
  }

  private ensureUploadDir() {
    if (!fs.existsSync(this.uploadDir)) {
      fs.mkdirSync(this.uploadDir, { recursive: true });
    }
    const subdirs = ['documents', 'temp', 'exports'];
    subdirs.forEach((dir) => {
      const fullPath = path.join(this.uploadDir, dir);
      if (!fs.existsSync(fullPath)) {
        fs.mkdirSync(fullPath, { recursive: true });
      }
    });
  }

  safePath(file: string) {
    const base = fs.realpathSync(this.uploadDir);
    const full = path.resolve(file);
    const actual = fs.existsSync(full)
      ? fs.realpathSync(full)
      : path.join(fs.realpathSync(path.dirname(full)), path.basename(full));
    const rel = path.relative(base, actual);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || actual !== full)
      throw new Error('Invalid storage path');
    return full;
  }

  async saveFile(
    buffer: Buffer,
    originalName: string,
    category: string = 'documents',
  ): Promise<{ path: string; url: string; size: number }> {
    const ext = path.extname(originalName);
    const fileName = `${uuidv4()}${ext}`;
    const relativePath = path.join(category, fileName);
    const fullPath = path.join(this.uploadDir, relativePath);

    await fs.promises.writeFile(this.safePath(fullPath), buffer, { flag: 'wx', mode: 0o600 });

    const url = `/uploads/${relativePath.replace(/\\/g, '/')}`;

    return {
      path: fullPath,
      url,
      size: buffer.length,
    };
  }

  async readFile(filePath: string): Promise<Buffer> {
    this.safePath(filePath);
    if (!fs.existsSync(filePath)) {
      throw new Error(`File not found: ${filePath}`);
    }
    return fs.readFileSync(filePath);
  }

  async deleteFile(filePath: string): Promise<void> {
    this.safePath(filePath);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      this.logger.log(`Deleted file: ${filePath}`);
    }
  }

  async getFileStats(filePath: string) {
    const stats = fs.statSync(this.safePath(filePath));
    return { size: stats.size, createdAt: stats.birthtime, modifiedAt: stats.mtime };
  }

  getMimeType(filename: string): string {
    return mime.lookup(filename) || 'application/octet-stream';
  }

  async getTotalStorageUsed(userId: string): Promise<number> {
    // In production, query from DB
    return 0;
  }
}
