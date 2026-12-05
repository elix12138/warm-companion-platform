import { BadRequestException, Body, Controller, Delete, Get, Inject, NotFoundException, Param, Post } from "@nestjs/common";
import {
  createKnowledgeBaseSchema, importKnowledgeDocumentSchema,
  knowledgeSearchRequestSchema, patchKnowledgeGrantSchema
} from "@warm/contracts";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { KnowledgeError, KnowledgeService } from "./knowledge.service.js";

@Controller("studio/knowledge")
export class KnowledgeController {
  constructor(@Inject(KnowledgeService) private readonly knowledge: KnowledgeService) {}

  private async action<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); }
    catch (error) {
      if (error instanceof KnowledgeError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.knowledge.list(user.id);
  }

  @Post()
  async create(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    const parsed = createKnowledgeBaseSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.action(() => this.knowledge.create(user.id, parsed.data));
  }

  @Post("search")
  async search(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    const parsed = knowledgeSearchRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.action(() => this.knowledge.search({ userId: user.id, ...parsed.data }));
  }

  @Post(":id/documents")
  async importDocument(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    const parsed = importKnowledgeDocumentSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    const result = await this.action(() => this.knowledge.importDocument(user.id, id, parsed.data));
    if (!result) throw new NotFoundException("知识库不存在");
    return result;
  }

  @Post("documents/:documentId/retry")
  async retry(@CurrentUser() user: AuthenticatedUser, @Param("documentId") documentId: string) {
    const result = await this.knowledge.retry(user.id, documentId);
    if (!result) throw new NotFoundException("文档不存在");
    return result;
  }

  @Delete("documents/:documentId")
  async removeDocument(@CurrentUser() user: AuthenticatedUser, @Param("documentId") documentId: string) {
    if (!await this.knowledge.removeDocument(user.id, documentId)) throw new NotFoundException("文档不存在");
    return { deleted: true };
  }

  @Post(":id/grants")
  async grant(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    const parsed = patchKnowledgeGrantSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    const result = await this.action(() => this.knowledge.setGrant(user.id, id, parsed.data.agentId, parsed.data.enabled));
    if (!result) throw new NotFoundException("知识库不存在");
    return result;
  }

  @Delete(":id")
  async removeBase(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    if (!await this.knowledge.removeBase(user.id, id)) throw new NotFoundException("知识库不存在");
    return { deleted: true };
  }
}
