"""Identifiers (architecture doc): ULIDs for events and turns."""

from __future__ import annotations

import os
import threading
import time

_CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_lock = threading.Lock()
_last = (0, 0)


def ulid() -> str:
    """A 26-character ULID; monotonic within one process."""
    global _last
    with _lock:
        ms = int(time.time() * 1000)
        rand = int.from_bytes(os.urandom(10), "big")
        if ms <= _last[0]:
            ms = _last[0]
            rand = (_last[1] + 1) & ((1 << 80) - 1)
        _last = (ms, rand)
    value = (ms << 80) | rand
    return "".join(_CROCKFORD[(value >> (5 * i)) & 31] for i in range(25, -1, -1))


def turn_id() -> str:
    return "t-" + ulid()


def review_id() -> str:
    return "r-" + ulid()
