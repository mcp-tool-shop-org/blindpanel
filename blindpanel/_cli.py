"""Shared error reporting for file-based command entry points."""

import sys
from functools import wraps


def input_errors(command):
    @wraps(command)
    def run(*args, **kwargs):
        try:
            return command(*args, **kwargs)
        except (OSError, ValueError, KeyError, RuntimeError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 2

    return run
