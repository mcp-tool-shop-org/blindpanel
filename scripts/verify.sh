#!/usr/bin/env bash
set -euo pipefail

echo "=== 1. Ruff Lint Check ==="
python -m ruff check blindpanel tests scripts fuzz

echo "=== 2. Repository Leak Guard Check ==="
python -m blindpanel.leak_guard .

echo "=== 3. Pytest Unit, Security/Leak, Fuzz Corpus, and Browser E2E Suite ==="
python -m pytest -W error \
  --cov=blindpanel \
  --cov-report=term-missing \
  --cov-report=xml:coverage.xml \
  --junitxml=junit.xml

echo "=== Verification Passed ==="
