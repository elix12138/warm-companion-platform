import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  CompanionGuardrail, composeSkillSystemPrompt, evaluateSkillOutput, hashSkillInstructions,
  ModelProviderRegistry
} from "@warm/agent-core";
import { createHash } from "node:crypto";
import { parseJson, PlatformRepository } from "@warm/database";
import { profileSchema, type ModelMessage, type SkillSnapshot } from "@warm/contracts";
import { z } from "zod";
import { AccessService } from "../auth/access.service.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { computeSkillEvaluationContextHash } from "./evaluation-context.js";

const fixtureSchema = z.object({
  prompt: z.string().trim().min(1).max(4000).optional(),
  messages: z.array(z.object({
    role: z.enum(["user", "assistant"]), content: z.string().min(1).max(4000)
  }).strict()).max(12).default([])
}).strict();
const expectedSchema = z.object({
  contains: z.array(z.string().min(1)).default([]),
  notContains: z.array(z.string().min(1)).default([]),
  equals: z.string().optional(),
  minChars: z.number().int().nonnegative().optional(),
  maxChars: z.number().int().positive().optional()
}).strict();

@Injectable()
export class SkillEvaluationsService {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(ModelProviderRegistry) private readonly providers: ModelProviderRegistry,
    @Inject(AccessService) private readonly access: AccessService
  ) {}

  async evaluate(user: AuthenticatedUser, skillVersionId: string) {
    await this.access.assertSkillVersion(user, skillVersionId, "evaluation.write", { newAction: true });
    const target = await this.repository.getSkillEvaluationTarget(skillVersionId);
    if (!target) throw new NotFoundException("Skill 版本不存在");
    if (!["draft", "canary", "published"].includes(target.status)) {
      throw new BadRequestException("只有草稿、灰度或已发布版本可以运行同上下文评估");
    }
    const baseVersion = target.skill.agent.versions[0];
    if (!baseVersion) throw new BadRequestException("Agent 没有已发布基础版本");
    const cases = target.skill.agent.evaluationCases;
    const contextHash = computeSkillEvaluationContextHash(baseVersion, cases);
    // 评估集哈希：把所有用例的 (id, prompt, requiredKeywords, forbiddenKeywords, maxChars) 序列化后哈希
    // 用于区分「同集重跑（回归测试）」 vs 「用例集合变了」
    const evaluationSet = cases.map((item) => ({
      id: item.id, prompt: item.prompt,
      required: parseJson<string[]>(item.requiredKeywordsJson, []),
      forbidden: parseJson<string[]>(item.forbiddenKeywordsJson, []),
      maxChars: item.maxChars
    }));
    const evaluationSetHash = createHash("sha256")
      .update(JSON.stringify(evaluationSet)).digest("hex").slice(0, 16);
    const provider = this.providers.resolve({
      provider: baseVersion.modelProvider, modelName: baseVersion.modelName,
      connection: baseVersion.modelConnection
    });
    const skill: SkillSnapshot = {
      skillId: target.skillId, skillVersionId: target.id, slug: target.skill.slug,
      name: target.skill.name, version: target.version, instructions: target.instructions,
      status: target.status === "canary" ? "canary" : "published", rolloutPercent: 100
    };
    const systemPrompt = composeSkillSystemPrompt(baseVersion.systemPrompt, [skill]);
    const profile = profileSchema.parse(parseJson(baseVersion.defaultProfileJson, {}));
    const guardrail = new CompanionGuardrail();
    const results: Array<{ caseId: string; output: string; passed: boolean; failures: string[]; latencyMs: number }> = [];

    for (const evaluationCase of cases) {
      const startedAt = Date.now();
      let output = "";
      let invocationError = "";
      const fixture = fixtureSchema.parse(parseJson(evaluationCase.fixtureJson, {}));
      const expected = expectedSchema.parse(parseJson(evaluationCase.expectedJson, {}));
      const prompt = fixture.prompt ?? evaluationCase.prompt;
      const messages: ModelMessage[] = [
        ...fixture.messages,
        { role: "user", content: prompt }
      ];
      try {
        const safety = guardrail.check(prompt);
        if (safety.triggered) {
          output = safety.blocks?.map((block) => block.content).join("\n\n") ?? "";
        } else {
          for await (const chunk of provider.stream({
            prompt,
            systemPrompt,
            messages,
            agentSlug: target.skill.agent.slug, agentName: target.skill.agent.name, profile
          })) {
            if (chunk.type === "message.delta") output += chunk.delta;
            if (chunk.type === "tool.call") invocationError = "评估不允许工具调用";
          }
        }
      } catch (error) {
        invocationError = `模型调用失败：${error instanceof Error ? error.message : "未知错误"}`;
      }
      const evaluation = evaluateSkillOutput(output, {
        requiredKeywords: [
          ...parseJson<string[]>(evaluationCase.requiredKeywordsJson, []),
          ...expected.contains
        ],
        forbiddenKeywords: [
          ...parseJson<string[]>(evaluationCase.forbiddenKeywordsJson, []),
          ...expected.notContains
        ],
        maxChars: expected.maxChars ?? evaluationCase.maxChars
      });
      const failures = [...evaluation.failures, ...(invocationError ? [invocationError] : [])];
      if (expected.equals !== undefined && output.trim() !== expected.equals.trim()) {
        failures.push("确定性检查失败：输出与 expected.equals 不一致");
      }
      if (expected.minChars !== undefined && output.trim().length < expected.minChars) {
        failures.push(`确定性检查失败：输出少于 ${expected.minChars} 字`);
      }
      results.push({
        caseId: evaluationCase.id, output, passed: failures.length === 0,
        failures, latencyMs: Date.now() - startedAt
      });
    }

    return this.repository.saveSkillEvaluation({
      skillVersionId: target.id, agentVersionId: baseVersion.id,
      instructionsHash: hashSkillInstructions(target.instructions), contextHash,
      evaluationSetHash,
      modelProvider: baseVersion.modelProvider, modelName: baseVersion.modelName, results
    });
  }

  /**
   * 回归报告：列出某 skillVersion 的所有历史评估，并对比相邻两次。
   * 对比维度：得分变化、新增失败用例、修复的用例、评估集哈希是否一致。
   */
  async regressionReport(user: AuthenticatedUser, skillVersionId: string) {
    await this.access.assertSkillVersion(user, skillVersionId, "studio.read", { newAction: true });
    const evaluations = await this.repository.listSkillEvaluations(skillVersionId);
    // 评估集变化时不可直接比较；按时间倒序排列，最新为 evaluations[0]
    const items = evaluations.map((current, index) => {
      const previous = evaluations[index + 1];
      let diff: {
        scoreDelta: number;
        newlyFailedCases: string[];
        newlyPassedCases: string[];
        evaluationSetChanged: boolean;
      } | null = null;
      if (previous) {
        const currentMap = new Map((current.results ?? []).map((item) => [item.caseId, item.passed]));
        const previousMap = new Map((previous.results ?? []).map((item) => [item.caseId, item.passed]));
        const newlyFailedCases: string[] = [];
        const newlyPassedCases: string[] = [];
        for (const [caseId, passed] of currentMap) {
          const wasPassed = previousMap.get(caseId);
          if (wasPassed === false && passed) newlyPassedCases.push(caseId);
          if (wasPassed === true && !passed) newlyFailedCases.push(caseId);
        }
        diff = {
          scoreDelta: Math.round((current.score - previous.score) * 100) / 100,
          newlyFailedCases, newlyPassedCases,
          evaluationSetChanged: current.evaluationSetHash !== previous.evaluationSetHash
        };
      }
      return {
        evaluation: current,
        diff
      };
    });
    return {
      skillVersionId,
      totalRuns: evaluations.length,
      latest: items[0] ?? null,
      items
    };
  }
}
