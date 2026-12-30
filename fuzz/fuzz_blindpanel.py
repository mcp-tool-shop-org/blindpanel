#!/usr/bin/env python3
"""Coverage-guided Atheris fuzz target for blindpanel validation, sanitization, leak scanning, and unblinding."""
from __future__ import annotations

import json
import sys
from typing import Any, Dict, List

try:
    import atheris
except ImportError:  # pragma: no cover - native Atheris wheel is Linux/macOS only
    atheris = None  # type: ignore[assignment]

if atheris is not None:
    with atheris.instrument_imports():
        from blindpanel.leak_guard import scan_text_content_for_leaks
        from blindpanel.schema import (
            SUPPORTED_METHODS,
            letters_for_count,
            validate_and_normalize_config,
            validate_question2_spec,
        )
        from blindpanel.server import _sanitize_header_filename
        from blindpanel.unblind import canonical_map_hash, reconstruct_session_answers, unblind_session
else:
    from blindpanel.leak_guard import scan_text_content_for_leaks
    from blindpanel.schema import (
        SUPPORTED_METHODS,
        letters_for_count,
        validate_and_normalize_config,
        validate_question2_spec,
    )
    from blindpanel.server import _sanitize_header_filename
    from blindpanel.unblind import canonical_map_hash, reconstruct_session_answers, unblind_session

_METHODS_TUPLE = tuple(sorted(SUPPORTED_METHODS))
_REL_PATHS = ("sample.json", "sample.toml", "sample.py", "docs_note.md", "divergence_check.py")
_EVENT_TYPES = ("item_complete", "step", "undo", "flag_flawed", "note", "unknown")


class _ByteCursor:
    """Deterministic structured reader over raw fuzzer bytes (works with or without native Atheris)."""

    def __init__(self, data: bytes) -> None:
        self._buf = data
        self._pos = 0

    def uint8(self) -> int:
        if self._pos >= len(self._buf):
            return 0
        val = self._buf[self._pos]
        self._pos += 1
        return val

    def flag(self) -> bool:
        return (self.uint8() & 1) == 1

    def pick(self, seq: tuple[Any, ...] | List[Any]) -> Any:
        return seq[self.uint8() % len(seq)]

    def text(self, max_bytes: int = 48) -> str:
        if self._pos >= len(self._buf):
            return ""
        n = self.uint8() % (max_bytes + 1)
        raw = self._buf[self._pos : self._pos + n]
        self._pos += len(raw)
        return raw.decode("utf-8", errors="replace")


def _fuzz_header_and_leak_guard(cur: _ByteCursor, raw_text: str) -> None:
    sanitized = _sanitize_header_filename(raw_text)
    assert "\r" not in sanitized
    assert "\n" not in sanitized
    assert len(sanitized) >= 1

    rel_path = cur.pick(_REL_PATHS)
    violations = scan_text_content_for_leaks(rel_path, raw_text)
    assert isinstance(violations, list)
    assert all(isinstance(v, str) for v in violations)


def _fuzz_raw_json_parsers(raw_text: str) -> None:
    try:
        parsed = json.loads(raw_text)
    except (json.JSONDecodeError, UnicodeDecodeError, ValueError):
        return

    if isinstance(parsed, dict):
        for forbid in (False, True):
            try:
                norm = validate_and_normalize_config(parsed, forbid_study_blinding_data=forbid)
                assert norm["schema_version"] in ("blindpanel-config-v1", "1.0")
                assert len(norm["blocks"]) >= 1
            except (ValueError, TypeError, OverflowError):
                pass

        try:
            q2 = validate_question2_spec(parsed)
            assert len(q2["options"]) >= 2
        except (ValueError, TypeError, OverflowError):
            pass


def _fuzz_structured_schema_and_replay(cur: _ByteCursor) -> None:
    method = cur.pick(_METHODS_TUPLE)
    num_arms = (cur.uint8() % 5) + 1
    arms = [f"SYNTH_{idx + 1}" for idx in range(num_arms)]

    try:
        lets = letters_for_count((cur.uint8() % 30) - 2)
        assert 1 <= len(lets) <= 26
    except ValueError:
        pass

    item: Dict[str, Any] = {
        "cell_id": cur.text(16) or "C1",
        "prompt_id": cur.text(8) or "P1",
        "prompt_type": "manipulation" if cur.flag() else "scene",
        "prompt": cur.text(32),
        "is_warmup": cur.flag(),
        "is_repeat": cur.flag(),
        "ask_q2": cur.flag(),
    }
    cfg: Dict[str, Any] = {
        "schema_version": "blindpanel-config-v1" if cur.flag() else cur.text(12),
        "study_id": cur.text(16) or "fuzz-study",
        "blocks": [
            {
                "block_id": cur.text(10) or "b1",
                "method": method,
                "arms": arms,
                "allow_unsure": cur.flag(),
                "require_full_play": cur.flag(),
                "items": [item],
            }
        ],
    }

    try:
        norm = validate_and_normalize_config(cfg, forbid_study_blinding_data=cur.flag())
        assert len(norm["flat_items"]) == 1
    except (ValueError, TypeError, OverflowError):
        pass

    # Exercise deterministic replay and tamper verification on a 3-arm sealed map
    l2a = {"A": "SYNTH_1", "B": "SYNTH_2", "C": "SYNTH_3"}
    row_tok = "fuzz_commit_token"
    from blindpanel.unblind import canonical_sealed_manifest_sha256, validate_session

    manifest = [
        {"global_index": 0, "cell_id": "C1", "arm": arm, "letter": letter,
         "original_sha256": "ab" * 32, "salted_name": f"{letter}.mp4"}
        for letter, arm in l2a.items()
    ]
    sealed_map = {
        "sealed_manifest": manifest,
        "sealed_manifest_sha256": canonical_sealed_manifest_sha256(manifest),
        "study_id": "fuzz-replay",
        "secret_seed": "aa" * 32,
        "rows": [
            {
                "global_index": 0,
                "block_id": "b1",
                "item_index": 0,
                "cell_id": "C1",
                "prompt_id": "P1",
                "prompt_type": "manipulation",
                "method": "bws_3",
                "is_warmup": False,
                "is_repeat": False,
                "ask_q2": True,
                "letter_to_arm": l2a,
                "arm_to_letter": {v: k for k, v in l2a.items()},
                "salt": row_tok,
                "map_hash": canonical_map_hash(l2a, row_tok),
            }
        ],
    }

    binding = validate_session(sealed_map)
    events: List[Dict[str, Any]] = []
    event_count = (cur.uint8() % 6) + 1
    letters = ("A", "B", "C", "Z")
    for _ in range(event_count):
        etype = cur.pick(_EVENT_TYPES)
        b_let = cur.pick(letters)
        w_let = cur.pick(letters)
        events.append(
            {
                "event": etype,
                "session_sha256": binding,
                "global_index": cur.uint8() % 2,
                "best_letter": b_let,
                "worst_letter": w_let,
                "choice": b_let,
                "flawed": cur.flag(),
                "reason": cur.text(16),
                "notes": cur.text(16),
                "q2_by_letter": {"A": "yes", "B": "partly", "C": "no"},
            }
        )

    states = reconstruct_session_answers(sealed_map, events)
    assert 0 in states
    unblinded = unblind_session(sealed_map, events)
    assert "secret_seed" not in json.dumps(unblinded)


def TestOneInput(data: bytes) -> None:
    """Entry point invoked by Atheris and deterministic pytest corpus tests."""
    cur = _ByteCursor(data)
    raw_text = data.decode("utf-8", errors="replace")
    _fuzz_header_and_leak_guard(cur, raw_text)
    _fuzz_raw_json_parsers(raw_text)
    _fuzz_structured_schema_and_replay(cur)


def main() -> None:
    if atheris is None:
        raise RuntimeError("atheris native extension is required to run fuzz_blindpanel directly")
    atheris.Setup(sys.argv, TestOneInput)
    atheris.Fuzz()


if __name__ == "__main__":
    main()
