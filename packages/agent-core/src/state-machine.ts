import type { RunStatus } from "@warm/contracts";

const transitions: Record<RunStatus, readonly RunStatus[]> = {
  queued: ["preparing", "cancelled", "failed"],
  preparing: ["streaming", "waiting_approval", "cancelled", "failed"],
  streaming: ["waiting_approval", "succeeded", "cancelled", "failed"],
  waiting_approval: ["streaming", "cancelled", "failed"],
  succeeded: [],
  cancelled: [],
  failed: []
};

export function assertRunTransition(current: RunStatus, next: RunStatus): void {
  if (!transitions[current]?.includes(next)) {
    throw new Error(`非法 Run 状态迁移：${current} → ${next}`);
  }
}

export function isTerminalRun(status: RunStatus): boolean {
  return transitions[status]?.length === 0;
}
