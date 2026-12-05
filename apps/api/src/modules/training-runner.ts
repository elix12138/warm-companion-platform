import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const TRAINING_RUNNER = Symbol("TRAINING_RUNNER");
export const TRAINING_WORKER_ROOT = fileURLToPath(new URL("../../../../services/training-worker/", import.meta.url));
export const TRAINING_DATA_ROOT = fileURLToPath(new URL("../../../../.warm/training/", import.meta.url));

export interface TrainingRunRequest {
  taskPath: string;
  onLog: (line: string) => void;
  onExit: (code: number | null, error?: string) => void;
}
export interface TrainingRunHandle { pid: number | null }
export interface TrainingRunner {
  start(request: TrainingRunRequest): Promise<TrainingRunHandle>;
}

/** 唯一训练入口：固定 Python module + 服务端任务文件，绝不拼接 Shell 命令。 */
export class PythonTrainingRunner implements TrainingRunner {
  async start(request: TrainingRunRequest): Promise<TrainingRunHandle> {
    const child = spawn(process.env.TRAINING_PYTHON ?? "python", ["-m", "training_worker", "--task", request.taskPath], {
      cwd: TRAINING_WORKER_ROOT,
      shell: false,
      windowsHide: true,
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let exited = false;
    const exit = (code: number | null, error?: string) => {
      if (exited) return;
      exited = true;
      request.onExit(code, error);
    };
    const consume = (chunk: unknown) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.trim()) request.onLog(line.slice(0, 2000));
      }
    };
    child.stdout.on("data", consume);
    child.stderr.on("data", consume);
    child.once("error", (error) => exit(null, error.message));
    child.once("close", (code) => exit(code));
    return { pid: child.pid ?? null };
  }
}
