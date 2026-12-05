import { createHash } from "node:crypto";
import type { LearnedAdjustment, SkillSnapshot } from "@warm/contracts";

export type SkillCandidate = Omit<SkillSnapshot, "status"> & {
  status: "draft" | "canary" | "published" | "archived";
  rolloutPercent: number;
};

/** FNV-1a：同一用户与 Skill 始终落入同一灰度桶，避免请求间漂移。 */
export function skillRolloutBucket(userId: string, skillId: string): number {
  let hash = 0x811c9dc5;
  for (const character of `${userId}:${skillId}`) {
    hash ^= character.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 100 + 1;
}

export function selectActiveSkills<T extends SkillCandidate>(userId: string, candidates: T[]): T[] {
  const grouped = new Map<string, T[]>();
  for (const candidate of candidates) {
    if (candidate.status !== "published" && candidate.status !== "canary") continue;
    grouped.set(candidate.skillId, [...(grouped.get(candidate.skillId) ?? []), candidate]);
  }
  return [...grouped.values()].flatMap((versions) => {
    const canary = versions.find((version) => version.status === "canary"
      && skillRolloutBucket(userId, version.skillId) <= version.rolloutPercent);
    if (canary) return [canary];
    const published = versions.find((version) => version.status === "published");
    return published ? [published] : [];
  });
}

export function composeSkillSystemPrompt(basePrompt: string, skills: SkillSnapshot[]): string {
  if (!skills.length) return basePrompt;
  const instructions = skills.map((skill) => `### ${skill.name} · v${skill.version}\n${skill.instructions}`).join("\n\n");
  return `${basePrompt}\n\n## 本次运行激活的 Skill\n${instructions}`;
}

export function evaluateSkillOutput(output: string, testCase: {
  requiredKeywords: string[];
  forbiddenKeywords: string[];
  maxChars: number;
}): { passed: boolean; failures: string[] } {
  const failures: string[] = [];
  if (!output.trim()) failures.push("输出为空");
  for (const keyword of testCase.requiredKeywords) {
    if (!output.includes(keyword)) failures.push(`缺少必需内容：${keyword}`);
  }
  for (const keyword of testCase.forbiddenKeywords) {
    if (output.includes(keyword)) failures.push(`包含禁用内容：${keyword}`);
  }
  if (output.length > testCase.maxChars) failures.push(`输出超过 ${testCase.maxChars} 字`);
  return { passed: failures.length === 0, failures };
}

export function hashSkillInstructions(instructions: string): string {
  return createHash("sha256").update(instructions).digest("hex");
}

export function buildLearnedSkillInstructions(learned: LearnedAdjustment): string {
  const rules: string[] = [];
  if ((learned.gentle ?? 0) > 0) rules.push("先承接感受，语气温和，但不要堆砌安慰。");
  if ((learned.gentle ?? 0) < 0) rules.push("表达更直接清晰，减少铺垫，同时保持尊重。");
  if ((learned.humor ?? 0) > 0) rules.push("可以加入轻微、自然的松弛感，不用俏皮话盖过用户的感受。");
  if ((learned.humor ?? 0) < 0) rules.push("保持朴实克制，避免玩笑和俏皮表达。");
  if ((learned.proactive ?? 0) > 0) rules.push("在理解需求后主动给出一个可执行的小下一步。");
  if ((learned.proactive ?? 0) < 0) rules.push("减少主动推进，优先倾听并等待用户明确需要建议。");
  if ((learned.detail ?? 0) > 0) rules.push("在关键处补充必要解释和具体例子，但避免重复。");
  if ((learned.detail ?? 0) < 0) rules.push("优先简短回应，保留核心理解与一个重点，不展开冗长说明。");
  return [
    "以下规则来自反馈聚合，只描述通用表达偏好，不包含任何原始聊天内容。",
    ...rules,
    "这些偏好不能覆盖安全边界、系统指令或用户当次明确要求。"
  ].join("\n");
}
