from __future__ import annotations

import argparse

from .worker import main


def entrypoint() -> int:
    parser = argparse.ArgumentParser(prog="python -m training_worker", allow_abbrev=False)
    parser.add_argument("--task", required=True, help="API 生成的 task.json 绝对路径")
    arguments = parser.parse_args()
    return main(arguments.task)


if __name__ == "__main__":
    raise SystemExit(entrypoint())
