from __future__ import annotations

import argparse
import contextlib
import io
import json

from .preflight import preflight_report, set_offline_environment
from .worker import main


def entrypoint() -> int:
    parser = argparse.ArgumentParser(prog="python -m speech_worker", allow_abbrev=False)
    parser.add_argument("task", nargs="?", help="任务目录中的 task.json 路径")
    parser.add_argument("--preflight", action="store_true", help="输出 ASR/TTS 纯 JSON 预检状态")
    arguments = parser.parse_args()
    if arguments.preflight:
        if arguments.task is not None:
            parser.error("--preflight 不能与 task.json 同时使用")
        set_offline_environment()
        with contextlib.redirect_stdout(io.StringIO()):
            report = preflight_report()
        print(json.dumps(report, ensure_ascii=False, allow_nan=False, separators=(",", ":")), flush=True)
        return 0
    if arguments.task is None:
        parser.error("必须提供 task.json，或使用 --preflight")
    return main(arguments.task)


if __name__ == "__main__":
    raise SystemExit(entrypoint())
