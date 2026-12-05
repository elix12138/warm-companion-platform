import type { RouteAgent, SupervisorRoute } from "@warm/contracts";
import { CompanionGuardrail } from "./guardrail.js";

const specialists = [
  {
    slug: "xiaoyu", intent: "tasks" as const,
    pattern: /提醒我|待办|任务|日程|清单|安排|计划|标记完成|完成.*任务/,
    reason: "识别到任务或日程需求，交由生活事务伙伴处理"
  },
  {
    slug: "zhixia", intent: "emotional" as const,
    pattern: /难过|焦虑|委屈|低落|孤独|失眠|心情|情绪|恋爱|朋友|家人|关系|压力|疲惫|有点累/,
    reason: "识别到情绪与关系支持需求，交由温柔学姐陪伴"
  },
  {
    slug: "ache", intent: "work" as const,
    pattern: /工作|汇报|项目|职场|会议|加班|学习|考试|复习|职业/,
    reason: "识别到工作或学习议题，交由暖男学长协助梳理"
  }
];

/** 有界单跳路由：只选择一位专家，不进行自主多 Agent 循环。 */
export class WarmSupervisor {
  readonly id = "warm-supervisor-v1";

  constructor(private readonly guardrail = new CompanionGuardrail()) {}

  route(prompt: string, fromAgent: RouteAgent, candidates: RouteAgent[]): SupervisorRoute {
    const stay = (intent: SupervisorRoute["intent"], reason: string, toAgent = fromAgent): SupervisorRoute => ({
      supervisorId: this.id, intent, reason, handoff: toAgent.id !== fromAgent.id,
      fromAgent: { ...fromAgent }, toAgent: { ...toAgent }
    });
    if (this.guardrail.check(prompt).triggered) {
      return stay("safety", "安全支持保持当前陪伴者，不触发专家转接");
    }

    const explicit = candidates
      .filter((agent) => prompt.includes(agent.name))
      .sort((left, right) => prompt.indexOf(left.name) - prompt.indexOf(right.name))[0];
    if (explicit) return stay("explicit", `用户明确指定由${explicit.name}回应`, explicit);

    for (const specialist of specialists) {
      if (!specialist.pattern.test(prompt)) continue;
      const target = candidates.find((agent) => agent.slug === specialist.slug);
      if (target) return stay(specialist.intent, specialist.reason, target);
    }
    return stay("general", `没有需要转接的明确专家意图，由${fromAgent.name}继续回应`);
  }
}
