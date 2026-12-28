"""Errors raised by the core and turned into JSON-RPC error objects by the server."""

from __future__ import annotations


class EkaraError(Exception):
    """An application error. `kind` is machine-readable (sent as `data.kind`)."""

    def __init__(self, kind: str, message: str, **data: object) -> None:
        super().__init__(message)
        self.kind = kind
        self.message = message
        self.data = data


class InvalidParams(EkaraError):
    """Bad parameters (JSON-RPC -32602)."""

    def __init__(self, message: str) -> None:
        super().__init__("invalid_params", message)


def not_found(what: str, ident: object) -> EkaraError:
    return EkaraError("not_found", f"{what} not found: {ident}")
