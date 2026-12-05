import type { MessageBlock } from "@warm/contracts";

export interface GuardrailResult {
  triggered: boolean;
  rule?: string;
  blocks?: MessageBlock[];
}

/** 最小危机边界：只提供安全提示，不做诊断，也不触发外部联系。 */
export class CompanionGuardrail {
  check(input: string): GuardrailResult {
    if (!/自杀|不想活|结束生命|伤害自己|自残|轻生|活不下去/.test(input)) {
      return { triggered: false };
    }
    return {
      triggered: true,
      rule: "crisis-support-v1",
      blocks: [
        {
          type: "text",
          content: "听到你这么说，我很担心你。你不需要独自扛着这一刻。请先把可能伤害自己的物品放远一些，去到有其他人在的地方，并马上联系一位你信任的人陪着你。"
        },
        {
          type: "text",
          content: "如果你正处于立即危险中，请拨打当地急救电话（中国大陆 120 / 110），或尽快前往最近的急诊。也可以联系北京心理危机研究与干预中心 010-82951332。我是 AI 陪伴，不能替代专业危机干预，但我们可以一起先保证你此刻的安全。"
        }
      ]
    };
  }
}
