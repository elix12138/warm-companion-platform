import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  chunkKnowledgeText, cosineSimilarity, decodeFloat32Vector, encodeFloat32Vector,
  type EmbeddingProvider, type KnowledgeTextChunk
} from "@warm/agent-core";
import type { KnowledgeSearchResult } from "@warm/contracts";
import { PlatformRepository, toKnowledgeBase, toKnowledgeDocument } from "@warm/database";
import { PDFParse } from "pdf-parse";
import { AccessService } from "../auth/access.service.js";

export const KNOWLEDGE_EMBEDDING_FACTORY = Symbol("KNOWLEDGE_EMBEDDING_FACTORY");
export type KnowledgeEmbeddingFactory = (baseUrl: string, model: string) => EmbeddingProvider;
export class KnowledgeError extends Error {}

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_DOCUMENTS_PER_BASE = 100;
const MAX_CHUNKS_PER_BASE = 5000;
const MAX_SEARCH_CANDIDATES = 5000;
const EMBEDDING_BATCH_SIZE = 16;

const sha256 = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "知识库操作失败";

@Injectable()
export class KnowledgeService {
  private readonly activeIndexes = new Set<string>();

  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(KNOWLEDGE_EMBEDDING_FACTORY) private readonly embeddingFactory: KnowledgeEmbeddingFactory,
    @Inject(AccessService) private readonly access: AccessService
  ) {}

  async list(userId: string) {
    await this.access.authorizeById(userId, "knowledge.read");
    const rows = await this.repository.prisma.knowledgeBase.findMany({
      where: { ownerId: userId },
      include: {
        documents: { orderBy: { createdAt: "desc" } },
        grants: { orderBy: { createdAt: "asc" } }
      },
      orderBy: { updatedAt: "desc" }
    });
    return rows.map(toKnowledgeBase);
  }

  async create(userId: string, input: { name: string; description: string }) {
    await this.access.authorizeById(userId, "knowledge.write", { newAction: true });
    const existing = await this.repository.prisma.knowledgeBase.findFirst({ where: { ownerId: userId, name: input.name } });
    if (existing) throw new KnowledgeError("同名知识库已存在");
    const row = await this.repository.prisma.knowledgeBase.create({
      data: { ownerId: userId, name: input.name, description: input.description },
      include: { documents: true, grants: true }
    });
    return toKnowledgeBase(row);
  }

  async importDocument(userId: string, knowledgeBaseId: string, input: { fileName: string; mimeType?: string | undefined; contentBase64: string }) {
    await this.access.authorizeById(userId, "knowledge.write", { newAction: true, targetType: "knowledgeBase", targetId: knowledgeBaseId });
    const base = await this.repository.prisma.knowledgeBase.findFirst({ where: { id: knowledgeBaseId, ownerId: userId } });
    if (!base) return null;
    const extension = input.fileName.toLowerCase().match(/\.[^.]+$/)?.[0];
    if (!extension || ![".txt", ".md", ".markdown", ".pdf"].includes(extension)) {
      throw new KnowledgeError("仅支持 TXT、Markdown 和 PDF 文档");
    }
    if (input.contentBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.contentBase64)) {
      throw new KnowledgeError("文档 Base64 内容无效");
    }
    const source = Buffer.from(input.contentBase64, "base64");
    if (!source.length || source.length > MAX_FILE_BYTES) throw new KnowledgeError("文档不能为空且不能超过 5 MiB");
    const contentHash = sha256(source);
    const duplicate = await this.repository.prisma.knowledgeDocument.findUnique({
      where: { knowledgeBaseId_contentHash: { knowledgeBaseId, contentHash } }
    });
    if (duplicate) return { document: toKnowledgeDocument(duplicate), duplicate: true };
    const documentCount = await this.repository.prisma.knowledgeDocument.count({ where: { knowledgeBaseId } });
    if (documentCount >= MAX_DOCUMENTS_PER_BASE) throw new KnowledgeError(`每个知识库最多 ${MAX_DOCUMENTS_PER_BASE} 篇文档`);
    const row = await this.repository.prisma.knowledgeDocument.create({ data: {
      knowledgeBaseId, title: input.fileName, sourcePath: `local-upload/${input.fileName}`,
      mimeType: input.mimeType || (extension === ".pdf" ? "application/pdf" : "text/plain"),
      sourceContent: source, contentHash, status: "pending"
    } });
    this.startIndex(row.id);
    return { document: toKnowledgeDocument(row), duplicate: false };
  }

  async retry(userId: string, documentId: string) {
    await this.access.authorizeById(userId, "knowledge.write", { newAction: true, targetType: "knowledgeDocument", targetId: documentId });
    const row = await this.repository.prisma.knowledgeDocument.findFirst({
      where: { id: documentId, knowledgeBase: { ownerId: userId } }
    });
    if (!row) return null;
    if (row.status === "ready") return toKnowledgeDocument(row);
    await this.repository.prisma.knowledgeDocument.update({
      where: { id: row.id }, data: { status: "pending", error: null, indexedChunks: 0 }
    });
    this.startIndex(row.id);
    return toKnowledgeDocument(await this.repository.prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: row.id } }));
  }

  async removeDocument(userId: string, documentId: string) {
    await this.access.authorizeById(userId, "knowledge.write", { newAction: true, targetType: "knowledgeDocument", targetId: documentId });
    const result = await this.repository.prisma.knowledgeDocument.deleteMany({
      where: { id: documentId, knowledgeBase: { ownerId: userId } }
    });
    return result.count > 0;
  }

  async removeBase(userId: string, knowledgeBaseId: string) {
    await this.access.authorizeById(userId, "knowledge.write", { newAction: true, targetType: "knowledgeBase", targetId: knowledgeBaseId });
    const result = await this.repository.prisma.knowledgeBase.deleteMany({ where: { id: knowledgeBaseId, ownerId: userId } });
    return result.count > 0;
  }

  async setGrant(userId: string, knowledgeBaseId: string, agentId: string, enabled: boolean) {
    await this.access.authorizeById(userId, "knowledge.write", { newAction: true, targetType: "knowledgeBase", targetId: knowledgeBaseId });
    const base = await this.repository.prisma.knowledgeBase.findFirst({ where: { id: knowledgeBaseId, ownerId: userId } });
    if (!base) return null;
    await this.access.assertAgentForUser(userId, agentId, "knowledge.write");
    const agent = await this.repository.prisma.agent.findUnique({ where: { id: agentId }, select: { id: true } });
    if (!agent) throw new KnowledgeError("Agent 不存在");
    if (enabled) {
      await this.repository.prisma.knowledgeGrant.upsert({
        where: { knowledgeBaseId_agentId: { knowledgeBaseId, agentId } },
        update: {}, create: { knowledgeBaseId, agentId }
      });
    } else {
      await this.repository.prisma.knowledgeGrant.deleteMany({ where: { knowledgeBaseId, agentId } });
    }
    const rows = await this.list(userId);
    return rows.find((row) => row.id === knowledgeBaseId) ?? null;
  }

  async search(input: {
    userId: string;
    agentId?: string | undefined;
    knowledgeBaseIds?: string[];
    query: string;
    knowledgeBaseId?: string | undefined;
    limit?: number;
    abortSignal?: AbortSignal | undefined;
  }): Promise<KnowledgeSearchResult> {
    await this.access.authorizeById(input.userId, "knowledge.read", { targetType: "knowledgeBase", targetId: input.knowledgeBaseId ?? null });
    const bases = await this.repository.prisma.knowledgeBase.findMany({
      where: {
        ownerId: input.userId,
        ...(input.agentId ? { grants: { some: { agentId: input.agentId } } } : {}),
        ...(input.knowledgeBaseIds ? { id: { in: input.knowledgeBaseIds } } : {}),
        ...(input.knowledgeBaseId ? { id: input.knowledgeBaseId } : {})
      },
      select: { id: true, name: true, embeddingModel: true, embeddingDimensions: true }
    });
    if (input.knowledgeBaseId && !bases.some((base) => base.id === input.knowledgeBaseId)) {
      throw new KnowledgeError("知识库不存在、未授权或不在本次 Run 快照中");
    }
    if (!bases.length) return { query: input.query, hits: [] };
    const models = [...new Set(bases.map((base) => base.embeddingModel))];
    if (models.length !== 1) throw new KnowledgeError("一次检索的知识库必须使用相同 Embedding 模型");
    const model = models[0]!;
    const connection = await this.repository.prisma.modelConnection.findFirst({ orderBy: { createdAt: "asc" } });
    const provider = this.embeddingFactory(connection?.baseUrl ?? process.env.OLLAMA_BASE_URL ?? "http://localhost:11434", model);
    const [queryVector] = await provider.embed([input.query], input.abortSignal);
    if (!queryVector) throw new KnowledgeError("Embedding 服务未返回查询向量");
    const rows = await this.repository.prisma.knowledgeChunk.findMany({
      where: {
        knowledgeBaseId: { in: bases.map((base) => base.id) }, embeddingModel: model,
        document: { status: "ready" }
      },
      include: { document: { select: { title: true } } },
      orderBy: { createdAt: "desc" }, take: MAX_SEARCH_CANDIDATES
    });
    const baseById = new Map(bases.map((base) => [base.id, base]));
    const limit = Math.min(5, Math.max(1, input.limit ?? 5));
    const hits = rows.map((row) => {
      const base = baseById.get(row.knowledgeBaseId)!;
      if (row.dimensions !== queryVector.length || (base.embeddingDimensions && base.embeddingDimensions !== queryVector.length)) return null;
      const score = cosineSimilarity(queryVector, decodeFloat32Vector(row.embedding));
      if (!Number.isFinite(score) || score < 0.2) return null;
      return {
        chunkId: row.id, knowledgeBaseId: row.knowledgeBaseId, knowledgeBaseName: base.name,
        documentId: row.documentId, title: row.document.title, snippet: row.content.slice(0, 500),
        pageNumber: row.pageNumber, startOffset: row.startOffset, endOffset: row.endOffset, score
      };
    }).filter((hit) => hit !== null).sort((left, right) => right.score - left.score).slice(0, limit);
    return { query: input.query, hits };
  }

  private startIndex(documentId: string) {
    if (this.activeIndexes.has(documentId)) return;
    this.activeIndexes.add(documentId);
    void this.indexDocument(documentId).finally(() => this.activeIndexes.delete(documentId));
  }

  private async indexDocument(documentId: string) {
    const claimed = await this.repository.prisma.knowledgeDocument.updateMany({
      where: { id: documentId, status: { in: ["pending", "failed"] } }, data: { status: "parsing", error: null }
    });
    if (!claimed.count) return;
    try {
      const document = await this.repository.prisma.knowledgeDocument.findUniqueOrThrow({
        where: { id: documentId }, include: { knowledgeBase: true }
      });
      const chunks = await this.parseChunks(document.sourceContent, document.title);
      if (!chunks.length) throw new KnowledgeError("文档没有可索引的文字内容");
      const unique = [...new Map(chunks.map((chunk) => [sha256(chunk.content), chunk])).values()];
      const existingChunks = await this.repository.prisma.knowledgeChunk.count({
        where: { knowledgeBaseId: document.knowledgeBaseId, documentId: { not: documentId } }
      });
      if (existingChunks + unique.length > MAX_CHUNKS_PER_BASE) throw new KnowledgeError(`每个知识库最多 ${MAX_CHUNKS_PER_BASE} 个分块`);
      await this.repository.prisma.$transaction(async (tx) => {
        await tx.knowledgeChunk.deleteMany({ where: { documentId } });
        await tx.knowledgeDocument.update({ where: { id: documentId }, data: {
          status: "indexing", chunkCount: unique.length, indexedChunks: 0, error: null
        } });
      });
      const connection = await this.repository.prisma.modelConnection.findFirst({ orderBy: { createdAt: "asc" } });
      const provider = this.embeddingFactory(
        connection?.baseUrl ?? process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
        document.knowledgeBase.embeddingModel
      );
      let dimensions = document.knowledgeBase.embeddingDimensions;
      for (let offset = 0; offset < unique.length; offset += EMBEDDING_BATCH_SIZE) {
        const batch = unique.slice(offset, offset + EMBEDDING_BATCH_SIZE);
        const vectors = await provider.embed(batch.map((chunk) => chunk.content));
        if (vectors.length !== batch.length) throw new KnowledgeError("Embedding 返回数量与分块不一致");
        const data = batch.map((chunk, index) => {
          const vector = vectors[index]!;
          if (dimensions && vector.length !== dimensions) throw new KnowledgeError("Embedding 向量维度与知识库不一致");
          return {
            knowledgeBaseId: document.knowledgeBaseId, documentId,
            ordinal: offset + index, content: chunk.content, contentHash: sha256(chunk.content),
            embedding: encodeFloat32Vector(vector), embeddingModel: document.knowledgeBase.embeddingModel,
            dimensions: vector.length, startOffset: chunk.startOffset, endOffset: chunk.endOffset, pageNumber: chunk.pageNumber
          };
        });
        dimensions ??= data[0]?.dimensions ?? null;
        await this.repository.prisma.$transaction(async (tx) => {
          await tx.knowledgeChunk.createMany({ data });
          await tx.knowledgeDocument.update({ where: { id: documentId }, data: { indexedChunks: offset + batch.length } });
          await tx.knowledgeBase.update({ where: { id: document.knowledgeBaseId }, data: { embeddingDimensions: dimensions } });
        });
      }
      await this.repository.prisma.knowledgeDocument.update({
        where: { id: documentId }, data: { status: "ready", indexedAt: new Date(), error: null }
      });
    } catch (error) {
      await this.repository.prisma.knowledgeDocument.updateMany({
        where: { id: documentId }, data: { status: "failed", error: errorMessage(error).slice(0, 1000) }
      });
    }
  }

  private async parseChunks(source: Uint8Array, fileName: string): Promise<KnowledgeTextChunk[]> {
    if (!fileName.toLowerCase().endsWith(".pdf")) return chunkKnowledgeText(Buffer.from(source).toString("utf8"));
    const parser = new PDFParse({ data: Buffer.from(source) });
    try {
      const parsed = await parser.getText();
      const pages = parsed.text.split("\f").filter((page) => page.trim());
      return pages.flatMap((page, index) => chunkKnowledgeText(page, { pageNumber: pages.length > 1 ? index + 1 : undefined }));
    } finally {
      await parser.destroy();
    }
  }
}
