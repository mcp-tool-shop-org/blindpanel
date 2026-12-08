"""test_fuzz_corpus.py — Deterministic pytest execution of the Atheris fuzz harness (`fuzz/fuzz_blindpanel.py`)."""
from __future__ import annotations

import hashlib
import json

import pytest

from fuzz.fuzz_blindpanel import TestOneInput

CORPUS_SEEDS: list[bytes] = [
    b"",
    b"\x00",
    b"\xff" * 64,
    b"evil\r\nX-Injected: 1\r\nSet-Cookie: bad=1.csv",
    b"...\r\n...",
    b"{}",
    b"[]",
    b'{"clip_spec": "not-an-object"}',
    b'{"items": ["not-an-object"]}',
    b'{"schema_version": "0.0", "blocks": []}',
    b'{"prompt": "Valid question?", "options": [{"id": "y", "label": "Yes"}, {"id": "n", "label": "No"}]}',
    json.dumps(
        {
            "schema_version": "blindpanel-config-v1",
            "study_id": "corpus-bws3",
            "blocks": [
                {
                    "block_id": "b1",
                    "method": "bws_3",
                    "arms": ["SYNTH_1", "SYNTH_2", "SYNTH_3"],
                    "items": [{"cell_id": "C1", "prompt_id": "P1", "prompt_type": "manipulation"}],
                }
            ],
        }
    ).encode("utf-8"),
    json.dumps(
        {
            "schema_version": "blindpanel-config-v1",
            "study_id": "corpus-2afc",
            "blocks": [
                {
                    "block_id": "b2",
                    "method": "2afc",
                    "arms": ["SYNTH_1", "SYNTH_2"],
                    "items": [{"cell_id": "C2", "prompt_id": "P2", "prompt_type": "scene"}],
                }
            ],
        }
    ).encode("utf-8"),
]


@pytest.mark.parametrize("seed", CORPUS_SEEDS)
def test_fuzz_blindpanel_seed_corpus(seed: bytes) -> None:
    TestOneInput(seed)


def test_fuzz_blindpanel_deterministic_prng_sweep() -> None:
    """Run 250 deterministic SHA-256 byte streams through TestOneInput on every OS."""
    buf = b"blindpanel-fuzz-sweep-v1"
    for idx in range(250):
        digest_a = hashlib.sha256(buf + idx.to_bytes(4, "little")).digest()
        digest_b = hashlib.sha256(digest_a).digest()
        TestOneInput(digest_a + digest_b[: (idx % 33)])
