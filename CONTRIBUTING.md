# Contributing to blindpanel

Thank you for helping improve `blindpanel`.

## Prerequisites

- **Python** `>= 3.11`
- **[uv](https://docs.astral.sh/uv/)** for locked dependency management
- **Node.js** `>= 20` (optional, for regenerating `atlas/` architecture boundary maps)

## Development Setup

Clone the repository and synchronize the locked development environment:

```bash
uv sync --frozen --extra dev
uv run playwright install chromium
```

## Linting, Leak Guard, and Testing

All changes must pass strict linting, the repository leak guard, and the full test suite with warnings treated as errors (`-W error`):

```bash
# 1. Lint Python packages, tests, scripts, and fuzz targets
uv run ruff check blindpanel tests scripts fuzz

# 2. Verify zero study blinding artifacts or absolute local paths in tracked files
uv run python -m blindpanel.leak_guard .

# 3. Run unit, security, deterministic fuzz corpus, and headless browser E2E tests
uv run pytest -W error
```

To run only the fast non-browser tests during iteration:

```bash
uv run pytest -W error --ignore=tests/test_e2e_browser.py --ignore=tests/test_display_follow_ups.py
```

## Fuzzing

`fuzz/fuzz_blindpanel.py` provides an [Atheris](https://github.com/google/atheris) coverage-guided fuzz target covering configuration schema validation, leak-guard scanning, HTTP attachment filename sanitization, and offline unblinding replay.

- On Linux/macOS with `atheris` installed:
  ```bash
  python fuzz/fuzz_blindpanel.py -atheris_runs=50000
  ```
- On all platforms (including Windows), `tests/test_fuzz_corpus.py` exercises `TestOneInput` deterministically under `pytest`.

## Architecture Map (`atlas`)

Whenever files or directories are added or moved, regenerate and check the `atlas/` architecture map:

```bash
npx --yes @dogfood-lab/atlas@1.28.0 map
npx --yes @dogfood-lab/atlas@1.28.0 check
```

## Pull Request Guidelines

1. **Blinding & Privacy Hygiene**: Never commit study seeds, salts, per-item slot orders, `arm_map` files, real clip screenshots, or machine-specific local paths. `blindpanel.leak_guard` enforces these invariants in CI.
2. **Offline Runtime Guarantee**: Keep static assets (`blindpanel/static/`) free of external CDN links or runtime network dependencies.
3. **Tests & Warnings**: Include regression tests for every bug fix or feature, and ensure `uv run pytest -W error` passes cleanly.
4. **Security Issues**: Do not open public issues or pull requests for undisclosed security vulnerabilities; follow [SECURITY.md](SECURITY.md) instead.
