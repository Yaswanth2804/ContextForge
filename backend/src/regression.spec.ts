import { inspectUpload } from './documents/upload';
import { TextProcessorService } from './documents/text-processor.service';
import { ChatService } from './chat/chat.service';
import { SearchService } from './search/search.service';
import { EmbeddingsService } from './embeddings/embeddings.service';
import { AuthService } from './auth/auth.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';

test('rejects disguised documents and malformed archives', async () => {
  for (const name of ['a.pdf', 'a.zip', 'a.docx', 'a.json', '../a.txt'])
    await expect(inspectUpload(name, Buffer.from('plain text'))).rejects.toThrow();
});
test('archive bytes are counted and safe names preserved', async () => {
  const zip = new (require('jszip'))();
  zip.file('folder/test.txt', 'hello');
  const data = await zip.generateAsync({ type: 'nodebuffer' });
  const result = await inspectUpload('files.zip', data);
  expect(result.files[0].originalname).toBe('test.txt');
  await expect(inspectUpload('files.zip', data, { left: 4 })).rejects.toThrow();
});
test('bounded chunks preserve multilingual text', () => {
  const processor = new TextProcessorService();
  expect(processor.cleanText('東京')).toBe('東京');
  expect(processor.splitIntoChunks('a'.repeat(3500)).every((c) => c.content.length <= 1000)).toBe(true);
});
test('history is chronological with exactly one new message', async () => {
  const findMany = jest.fn().mockResolvedValue([
    { role: 'ASSISTANT', content: 'second' },
    { role: 'USER', content: 'first' },
  ]);
  const service = new ChatService(
    { message: { findMany } } as any,
    null,
    new ConfigService({ OPENAI_API_KEY: 'unused' }),
  );
  const messages = await service['buildMessageHistory']('chat', 'third');
  expect(messages.map((x) => x.content)).toEqual(['first', 'second', 'third']);
  expect(findMany.mock.calls[0][0]).toMatchObject({ take: 19, orderBy: { createdAt: 'desc' } });
});
test('nonmembers cannot invoke retrieval', async () => {
  const searchSimilar = jest.fn();
  const service = new SearchService(
    { workspaceMember: { findFirst: async () => null } } as any,
    { searchSimilar } as any,
  );
  await expect(service.search('question', 'user', 'foreign')).rejects.toThrow();
  expect(searchSimilar).not.toHaveBeenCalled();
});
test('hybrid search retains unique ranked sources and page metadata', async () => {
  const hit = { documentId: 'doc', chunkIndex: 0, pageNumber: 3, score: 0.9, content: 'policy' };
  const service = new SearchService(
    {
      workspaceMember: { findFirst: async () => ({}) },
      documentChunk: { findMany: async () => [{ ...hit, document: { name: 'guide' } }] },
    } as any,
    { searchSimilar: async () => [hit] } as any,
  );
  const data = await service.search('policy', 'user', 'workspace');
  expect(data.results).toHaveLength(1);
  expect(data.results[0]).toMatchObject(hit);
});
test('batching preserves order across batches', async () => {
  const service = Object.create(EmbeddingsService.prototype);
  service.extractor = jest.fn(async (texts) => ({ data: texts.flatMap((t) => Array(384).fill(+t)) }));
  service.vectorSize = 384;
  const result = await service.generateEmbeddings(Array.from({ length: 9 }, (_, i) => String(i)));
  expect(result[8][0]).toBe(8);
  expect(service.extractor).toHaveBeenCalledTimes(2);
});
test('refresh rotation rejects replay and inactive sessions', async () => {
  const user: any = { id: 'a', isActive: true, email: 'a@example.invalid', role: 'USER' };
  const db: any = {
    user: {
      updateMany: async ({ where, data }) => {
        if (where.refreshToken !== user.refreshToken) return { count: 0 };
        Object.assign(user, data);
        return { count: 1 };
      },
      update: async ({ data }) => Object.assign(user, data),
    },
  };
  const service = new AuthService(
    { findById: async () => user } as any,
    new JwtService(),
    new ConfigService({ JWT_SECRET: randomUUID(), JWT_REFRESH_SECRET: randomUUID() }),
    db,
  );
  const tokens = await service['generateTokens']('a', user.email, user.role);
  await service['updateRefreshToken']('a', tokens.refreshToken, 'dummy');
  const next = await service.refreshTokens('a', tokens.refreshToken);
  await expect(service.refreshTokens('a', tokens.refreshToken)).rejects.toThrow();
  user.isActive = false;
  await expect(service.refreshTokens('a', next.refreshToken)).rejects.toThrow();
});
test('password reset has a uniform public response and stores only a digest', async () => {
  const update = jest.fn();
  const service = new AuthService(
    { findByEmail: async (email) => (email ? { id: 'a', isActive: true } : null) } as any,
    null,
    new ConfigService(),
    { user: { update } } as any,
  );
  const result = await service.forgotPassword('a@example.invalid');
  expect(result).toEqual(await service.forgotPassword(''));
  expect(Object.keys(result)).toEqual(['message']);
  expect(update.mock.calls[0][0].data.resetToken).toMatch(/^[a-f0-9]{64}$/);
});
