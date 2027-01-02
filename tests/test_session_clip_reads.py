"""Session-local clip discovery and verification using temporary bytes only."""

import hashlib
import io
import json
import os
from collections import Counter
from pathlib import Path

import pytest

from blindpanel import cosmos3_study, server


@pytest.fixture
def launch(tmp_path):
    clips = tmp_path / "clips"
    clips.mkdir()
    for arm in "ABC":
        (clips / f"{arm}_cell.mp4").write_bytes(arm.encode() * 70000)
    config = tmp_path / "config.json"
    config.write_text(json.dumps({"blocks": [
        {"block_id": "one", "method": "abx", "arms": ["A", "B"],
         "items": [{"cell_id": "cell"}, {"cell_id": "cell-rep2"}]},
        {"block_id": "two", "method": "pairwise", "arms": ["B", "C"],
         "items": [{"cell_id": "cell-b2"}]},
    ]}), encoding="utf-8")

    def start(**kwargs):
        return server.BlindPanelSession(
            config_path=str(config), clips_dir=str(clips),
            sealed_map_path=str(tmp_path / "sealed.bin"),
            answers_path=str(tmp_path / "answers.jsonl"), **kwargs,
        )

    return start


def test_one_listing_and_one_chunked_read_per_path_each_launch(tmp_path, launch, monkeypatch):
    clips = tmp_path / "clips"
    expected = {str(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in clips.iterdir()}
    listings, opens, shapes = [], [], []
    listdir = os.listdir

    def counted_listdir(path):
        if Path(path) == clips:
            listings.append(path)
        return listdir(path)

    class BoundedReader(io.BytesIO):
        def read(self, size=-1):
            assert 0 < size <= 65536
            return super().read(size)

    def counted_open(path, mode, *args, **kwargs):
        if str(path) in expected:
            opens.append(str(path))
            return BoundedReader(Path(path).read_bytes())
        return open(path, mode, *args, **kwargs)

    def shape(path):
        shapes.append(path)
        return {"width": 832, "height": 480, "frames": 61, "fps": "24.0000"}

    monkeypatch.setattr(os, "listdir", counted_listdir)
    monkeypatch.setattr(cosmos3_study, "open", counted_open, raising=False)
    monkeypatch.setattr(server, "open", counted_open, raising=False)
    monkeypatch.setattr(server, "probe_clip_shape", shape)
    sessions = []
    for _ in range(2):
        listings.clear()
        opens.clear()
        shapes.clear()
        session = launch(verify_clip_shape=True)
        sessions.append(session)
        assert listings == [str(clips)]
        assert Counter(opens) == Counter(shapes) == Counter(expected.keys())
        assert session.verified_clip_count == 3
        assert len(session.salted_clip_routes) == 8  # Two ABX triples plus a pair.
        for item in session.flat_items:
            for spec in item["arms"].values():
                assert spec["sha256"] == expected[spec["resolved_path"]]
    assert sessions[0].sealed_map == sessions[1].sealed_map
    assert sessions[0].salted_clip_routes == sessions[1].salted_clip_routes


def replace_same_size(path):
    original = path.stat()
    other = path.with_suffix(".new")
    other.write_bytes(b"!" * original.st_size)
    os.utime(other, ns=(original.st_atime_ns, original.st_mtime_ns))
    other.replace(path)


def test_disappearance_after_listing_refused(tmp_path, launch, monkeypatch):
    list_entries = server.list_clip_entries

    def remove_after_listing(directory):
        entries = list_entries(directory)
        (tmp_path / "clips" / "B_cell.mp4").unlink()
        return entries

    monkeypatch.setattr(server, "list_clip_entries", remove_after_listing)
    with pytest.raises(ValueError, match="REFUSED AT LOAD: missing clip file"):
        launch()
    assert not (tmp_path / "sealed.bin").exists()


def test_replacement_before_fresh_verification_refused(tmp_path, launch, monkeypatch):
    verify = server.BlindPanelSession._verify_all_clips_against_sealed_manifest

    def replace_then_verify(self, *args, **kwargs):
        replace_same_size(tmp_path / "clips" / "B_cell.mp4")
        return verify(self, *args, **kwargs)

    monkeypatch.setattr(server.BlindPanelSession, "_verify_all_clips_against_sealed_manifest", replace_then_verify)
    with pytest.raises(ValueError, match="sha256 mismatch against sealed manifest"):
        launch()
    assert not (tmp_path / "sealed.bin").exists()


def test_resume_rechecks_replaced_and_missing_files(tmp_path, launch):
    launch()
    sealed = tmp_path / "sealed.bin"
    before = sealed.read_bytes()
    clip = tmp_path / "clips" / "A_cell.mp4"
    replace_same_size(clip)
    with pytest.raises(ValueError, match="sha256 mismatch against sealed manifest"):
        launch()
    clip.unlink()
    with pytest.raises(ValueError, match="missing clip file"):
        launch()
    assert sealed.read_bytes() == before


def test_shared_discovery_does_not_override_explicit_expectation(tmp_path, launch):
    config = tmp_path / "config.json"
    data = json.loads(config.read_text(encoding="utf-8"))
    specs = {}
    for arm in "BC":
        path = tmp_path / "clips" / f"{arm}_cell.mp4"
        specs[arm] = {"path": str(path), "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
    specs["B"]["sha256"] = "0" * 64
    data["blocks"][1]["items"][0]["arms"] = specs
    config.write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(ValueError, match="sha256 mismatch against sealed manifest"):
        launch()
    assert not (tmp_path / "sealed.bin").exists()


def test_discovery_prefers_direct_then_first_fallback(tmp_path, monkeypatch):
    names = ["mapped_z_cell.mp4", "mapped_a_cell.mp4", "mapped_cell.mp4"]
    for name in names:
        (tmp_path / name).write_bytes(name.encode())
    monkeypatch.setattr(os, "listdir", lambda path: names.copy())
    for chosen in ("mapped_cell.mp4", "mapped_z_cell.mp4"):
        result = cosmos3_study.discover_clips_in_dir(str(tmp_path), ["A"], "cell", {"A": "mapped"})
        assert result["A"] == {"path": str(tmp_path / chosen), "sha256": hashlib.sha256(chosen.encode()).hexdigest()}
        names.remove(chosen)
