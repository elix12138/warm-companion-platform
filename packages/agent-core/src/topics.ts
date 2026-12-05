import type { CompanionTopic } from "@warm/contracts";

export const companionTopics: CompanionTopic[] = [
  { id: "t-mood", category: "情绪照料", title: "今天心情不太好", description: "先被理解，不急着解决", prompt: "今天心情有点低落，能陪我待一会儿吗？", responseKey: "comfort" },
  { id: "t-work", category: "情绪照料", title: "想聊聊工作", description: "把压力和事情分开说", prompt: "最近工作压力有点大，我想整理一下。", responseKey: "work" },
  { id: "t-cheer", category: "情绪照料", title: "给我一点鼓励", description: "认真看见你的每一点努力", prompt: "可以给我一点真诚一点的鼓励吗？", responseKey: "cheer" },
  { id: "t-plan", category: "日常事务", title: "整理今日待办", description: "把事情变小，把节奏放慢", prompt: "帮我整理今天的待办，按重要程度排一下。", responseKey: "plan" },
  { id: "t-remind", category: "日常事务", title: "记住一件小事", description: "说给我听，我帮你收好", prompt: "提醒我明天下午给妈妈打个电话。", responseKey: "reminder" },
  { id: "t-food", category: "日常事务", title: "今晚吃什么", description: "照顾忙碌，也照顾胃口", prompt: "今晚有点累，吃什么简单又舒服？", responseKey: "food" },
  { id: "t-chat", category: "轻松唠唠", title: "随便唠唠", description: "没有主题，也可以开始", prompt: "没什么特别的事，就是想随便聊聊。", responseKey: "casual" },
  { id: "t-walk", category: "轻松唠唠", title: "分享一个瞬间", description: "今天有什么值得记住的小事", prompt: "今天下班路上看到晚霞，突然觉得很放松。", responseKey: "moment" }
];
