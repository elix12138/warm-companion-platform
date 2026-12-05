import type { MessageBlock, PersonalityProfile } from "@warm/contracts";
import type { ModelChunk, ModelProvider, ModelRequest } from "./ports.js";

export function cleanTaskTitle(text: string): string {
  const matched = text.match(/提醒我(.+)$/) || text.match(/待办[:：](.+)$/);
  const raw = matched?.[1] ?? "一件重要的小事";
  return raw.replace(/^[，,。\s]+|[。！!\s]+$/g, "").slice(0, 28) || "一件重要的小事";
}

export function inferAnnotation(text: string): string {
  const rules = [
    [/汇报|工作|加班|职场|项目|会议/, "工作压力"],
    [/学习|考试|复习|专注|作业/, "学习节奏"],
    [/失眠|睡眠|没睡好|晚睡|休息/, "作息关怀"],
    [/拒绝|边界|不希望|不要|别总/, "沟通边界"],
    [/喜欢|偏好|习惯|爱喝|爱吃/, "个人偏好"],
    [/提醒我|待办|日程|安排/, "事务委托"],
    [/难过|焦虑|心情|委屈|低落|压力|有点累|疲惫/, "情绪照料"]
  ] as const;
  return rules.find(([pattern]) => pattern.test(text))?.[1] ?? "日常片段";
}

function opening(slug: string, profile: PersonalityProfile): string {
  const warm: Record<string, string> = {
    ache: "我听见了。先不用急着让自己好起来，我们就在这儿慢慢说。",
    zhixia: "谢谢你愿意把这份感受告诉我。你不用表现得很好，真实一点就很好。",
    xiaoyu: "我在这儿。我们先把情绪和事情分开，照顾好感受，再慢慢整理。"
  };
  const direct: Record<string, string> = {
    ache: "我在。我们可以直接说说最卡住的地方，不用绕弯。",
    zhixia: "我在听。我们先把最关键的一点说清楚，再决定下一步。",
    xiaoyu: "我在。先抓住最重要的一件事，其他的暂时放一放。"
  };
  return (profile.gentle < 45 ? direct : warm)[slug] ?? warm.ache!;
}

function responseKey(prompt: string, explicit?: string): string {
  if (explicit) return explicit;
  if (/提醒我|待办/.test(prompt)) return "reminder";
  if (/工作|汇报|项目|加班|职场/.test(prompt)) return "work";
  if (/计划|整理|安排|清单/.test(prompt)) return "plan";
  if (/鼓励|打气|自我怀疑|做不到/.test(prompt)) return "cheer";
  if (/吃|晚餐|午饭|夜宵/.test(prompt)) return "food";
  if (/随便|唠唠|无聊|聊聊/.test(prompt)) return "casual";
  if (/晚霞|开心|放松|瞬间|分享/.test(prompt)) return "moment";
  if (/心情|难过|焦虑|委屈|低落|累|压力|睡/.test(prompt)) return "comfort";
  return "general";
}

export function buildMockBlocks(request: ModelRequest): MessageBlock[] {
  const knowledge = (request.systemPrompt ?? "").match(/\[([a-z][a-z0-9_-]{3,})\] 《[^》]+》\n([^\n]+)/i);
  if (knowledge) return [{ type: "text", content: `${knowledge[2]} [${knowledge[1]}]` }];
  const { prompt, agentSlug, profile } = request;
  const key = responseKey(prompt, request.responseKey);
  const start = opening(agentSlug, profile);
  const short = profile.detail < 45;
  const replies: Record<string, MessageBlock[]> = {
    comfort: [
      { type: "text", content: `${start}难受的时候，连日常的小事都可能变重，这不是你不够坚强。` },
      { type: "text", content: short ? "此刻只做一件小事：松开肩膀，慢慢呼吸三次。我会按你的节奏来。" : "如果愿意，可以告诉我：这份低落更像委屈、疲惫，还是说不清的空落？你也可以只回答一个词。此刻先松开肩膀，慢慢呼吸三次，不用一个人硬撑。" }
    ],
    work: [
      { type: "text", content: `${start}工作里的压力，常常不只是事情多，还有“必须做好”的紧绷。` },
      { type: "text", content: `我们先把它们分成两堆：今天真正需要做的，和我担心会发生但还没发生的。现在只从第一堆里选最小的一步。${short ? "" : "比如用十分钟列出汇报的三个要点，而不是要求自己一次完成全部。"}` }
    ],
    cheer: [
      { type: "text", content: "当然可以。不是那种“你一定最棒”的空话，而是我真的看见：你在很累的时候，仍然认真把日子往前推了一点。" },
      { type: "text", content: short ? "今天不必证明什么。做完眼前这一小步，就值得被自己好好肯定。" : "你不需要每天都高效，也不需要一直积极。允许疲惫、允许调整，反而是一种稳定的力量。今天完成一小步，就值得给自己一句：我已经很努力了。" }
    ],
    plan: [
      { type: "text", content: "好，我们不做一张让人喘不过气的清单。先按必须完成、可以推进、能够延后来整理。" },
      { type: "code", language: "today.js", content: "const 今日节奏 = [\n  { 优先: \"完成最重要的一件事\", 用时: \"25min\" },\n  { 缓冲: \"喝水 + 起身活动\", 用时: \"5min\" },\n  { 收尾: \"写下明天第一步\", 用时: \"3min\" }\n];" },
      { type: "text", content: "先只做第一项。剩下的我帮你放在这里，清单是工具，不是衡量你价值的标准。" }
    ],
    reminder: [
      { type: "text", content: `已经帮你收进「今日小事」啦：${cleanTaskTitle(prompt)}。` },
      { type: "text", content: short ? "到时候轻松去做就好，没完成也可以重新安排。" : "你不用一直惦记着。到合适的时候给自己一点余地，临时有变化也可以重新安排，照顾生活比死守计划更重要。" }
    ],
    food: [
      { type: "text", content: "累的时候，晚餐就别再变成一道难题。想要简单舒服的话，我会选番茄鸡蛋面，加一把青菜，热乎、省事，也不用做太多决定。" },
      { type: "text", content: short ? "如果不想开火，粥配鸡蛋和青菜也很好。" : "不想开火的话，就换成粥、鸡蛋和一份即食蔬菜。吃顿舒服的饭，不需要精致，能照顾到今天的自己就够了。" }
    ],
    casual: [
      { type: "text", content: "那我们就随便聊聊。愿意在普通的一天里找人说两句话，也是很自然、很值得被回应的需要。" },
      { type: "text", content: "此刻你周围有什么？窗外、桌上，或者手边的一杯水。随便挑一个告诉我，我们从这里开始。" }
    ],
    moment: [
      { type: "text", content: "这个瞬间很好。忙碌里能抬头看见晚霞，说明你仍然在认真感受生活，而不只是赶路。放松不是奖励，是你本来就需要的一部分。" },
      { type: "text", content: "我把它标注成今天的「轻盈片段」。以后翻到这里，也能记得这片晚风。" }
    ],
    general: [
      { type: "text", content: `${start}你不用一次把前因后果都讲清楚，想到哪里就说到哪里。` },
      { type: "text", content: short ? "你更希望我先听你说，还是一起想个办法？" : "为了让我更懂你的意思，可以再说一点：这件事里最让你在意的是什么？你也可以告诉我，此刻更需要我安静听你说，还是陪你一起理思路。" }
    ]
  };
  const blocks = structuredClone(replies[key] ?? replies.general)!;
  const last = [...blocks].reverse().find((block) => block.type === "text");
  if (last) {
    if (profile.humor >= 70) last.content += " 先给紧绷的心情松一格，喝口水，我们再出发。";
    if (profile.proactive >= 72) last.content += " 如果你愿意，我也可以继续陪你把下一步列清楚。";
    if (profile.proactive <= 35) last.content += " 你不用马上回复，先按自己的节奏来。";
  }
  return blocks;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class MockModelProvider implements ModelProvider {
  constructor(private readonly delayMs = 28) {}

  async *stream(request: ModelRequest): AsyncIterable<ModelChunk> {
    const hasToolResult = request.messages?.some((message) => message.role === "tool") ?? false;
    if (!hasToolResult && /提醒我|待办[:：]/.test(request.prompt) && request.tools?.some((tool) => tool.name === "task.create")) {
      yield {
        type: "tool.call",
        toolCall: { id: "mock-task-create", name: "task.create", arguments: { title: cleanTaskTitle(request.prompt) } }
      };
      return;
    }
    const taskId = request.prompt.match(/任务\s+([^\s，。]+)/)?.[1];
    if (!hasToolResult && taskId && /完成/.test(request.prompt) && request.tools?.some((tool) => tool.name === "task.update")) {
      yield {
        type: "tool.call",
        toolCall: { id: "mock-task-update", name: "task.update", arguments: { taskId, done: true } }
      };
      return;
    }
    const blocks = buildMockBlocks(request);
    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
      const block = blocks[blockIndex]!;
      for (let offset = 0; offset < block.content.length; offset += 10) {
        const delta = block.content.slice(offset, offset + 10);
        if (this.delayMs > 0) await pause(this.delayMs);
        yield { type: "message.delta", blockIndex, block: { ...block, content: "" }, delta };
      }
    }
    yield { type: "annotation.created", label: inferAnnotation(request.prompt) };
  }
}
