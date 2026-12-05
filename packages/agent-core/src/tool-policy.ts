export interface ToolPolicyDecision {
  requiresApproval: boolean;
  reason: string;
}

const explicitAction = /(提醒我|帮我|请|创建|新增|添加|记下|记住|安排|标记|完成|修改|更新)/;
const negatedAction = /(不要|不用|别|禁止|无需).{0,12}(创建|新增|添加|提醒|记下|记住|安排|修改|更新|完成)/;
const sensitiveMemory = /(身份证|护照|银行卡|密码|病历|诊断|抑郁|自杀|自伤|家庭住址|手机号|电话号码|收入|债务)/;

export function evaluateToolPolicy(
  name: string,
  args: Record<string, unknown>,
  prompt: string
): ToolPolicyDecision {
  // 外部 MCP 工具一律需要审批：参数与副作用都发生在我们之外，无法静态判断。
  if (name.startsWith("mcp:")) {
    return { requiresApproval: true, reason: `外部工具 ${name} 调用远端服务，需要你的确认后再执行` };
  }
  if (name === "task.update") {
    return { requiresApproval: true, reason: "修改或完成既有任务需要你的确认" };
  }
  if (name === "memory.save") {
    const sensitive = args.sensitive === true || sensitiveMemory.test(String(args.label ?? ""));
    if (sensitive) return { requiresApproval: true, reason: "这段记忆可能包含敏感信息，需要你确认后保存" };
  }
  if (["task.create", "schedule.create", "memory.save"].includes(name)) {
    if (!explicitAction.test(prompt) || negatedAction.test(prompt)) {
      return { requiresApproval: true, reason: "当前指令不够明确，写入前需要你的确认" };
    }
  }
  return { requiresApproval: false, reason: "只读或明确指令下的普通写入自动执行" };
}
