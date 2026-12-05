from __future__ import annotations

import threading


class TrainingInterrupted(RuntimeError):
    pass


class CancellationToken:
    def __init__(self) -> None:
        self._event = threading.Event()
        self._reason = "训练被中断，可通过原任务恢复"

    @property
    def cancelled(self) -> bool:
        return self._event.is_set()

    @property
    def reason(self) -> str:
        return self._reason

    def request(self, reason: str = "训练被中断，可通过原任务恢复") -> None:
        self._reason = reason
        self._event.set()

    def raise_if_cancelled(self) -> None:
        if self.cancelled:
            raise TrainingInterrupted(self.reason)
