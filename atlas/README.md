# blindpanel: how it works

Mapped at 2026-12-05 from commit 5601879 by Atlas 1.28.0.

## What this is

7 parts, mostly Python (15 files), CSS (1), HTML (1), JavaScript (1) and shell (1). Work enters through 6 doors; the busiest is CI, which reaches 3 parts. People run blindpanel, blindpanel-build-cosmos3, blindpanel-composition-divergence, blindpanel-leak-guard and blindpanel-unblind.

## What changed since the last map

This is the first map.

## What comes in

1. **CI.** On a pull request; on a push to main touching 8 paths; or by hand. Runs blindpanel/leak_guard.py, scripts/verify.sh and tests/; checks blindpanel/ and scripts/.
2. **blindpanel** (a command people run). Runs blindpanel/server.py.
3. **blindpanel-build-cosmos3** (a command people run). Runs blindpanel/cosmos3_study.py.
4. **blindpanel-composition-divergence** (a command people run). Runs blindpanel/composition_divergence.py.
5. **blindpanel-leak-guard** (a command people run). Runs blindpanel/leak_guard.py.
6. **blindpanel-unblind** (a command people run). Runs blindpanel/unblind.py.

## What happens through CI

1. The workflow runs blindpanel/leak_guard.py in blindpanel, scripts/verify.sh in scripts and tests/ in tests; it checks blindpanel/ in blindpanel and scripts/ in scripts.
2. It writes to docs/screenshots/block1-mock-clips-*-*x*.png, docs/screenshots/block2-card-mock-clips-*x*.png and docs/screenshots/mock_manifest.json.
3. It uploads coverage to Codecov.

## Who reads the results

- **docs/screenshots/** is read by scripts/capture_mock_screenshots.py.

## The other doors

**blindpanel** (a command people run) runs blindpanel/server.py.

**blindpanel-build-cosmos3** (a command people run) runs blindpanel/cosmos3_study.py.

**blindpanel-composition-divergence** (a command people run) runs blindpanel/composition_divergence.py.

**blindpanel-leak-guard** (a command people run) runs blindpanel/leak_guard.py and writes to docs/screenshots/block1-mock-clips-*-*x*.png, docs/screenshots/block2-card-mock-clips-*x*.png and docs/screenshots/mock_manifest.json.

**blindpanel-unblind** (a command people run) runs blindpanel/unblind.py.

## What breaks what

- **blindpanel** is imported by 1 part (scripts), and by 1 more only from tests; it sits on the path of 6 doors.

## What tends to change together

No two source files changed together often enough to name.

Window: 180 days; a pair counts from 3 shared commits, since the window holds fewer than 30 qualifying commits.

## What no test touches

- **scripts** is imported by no test.

## Written but never read

- **docs/screenshots/block1-mock-clips-*-*x*.png** is written by blindpanel/mock_clips.py and read by nothing else in this repository.
- **docs/screenshots/block2-card-mock-clips-*x*.png** is written by blindpanel/mock_clips.py and read by nothing else in this repository.
- **docs/screenshots/mock_manifest.json** is written by blindpanel/mock_clips.py and read by nothing else in this repository.

## Helpers that look duplicated

No two parts export a helper that looks alike.

## Generated, never hand-edited

- **docs/screenshots/block1-mock-clips-*-*x*.png** is written by blindpanel/mock_clips.py.
- **docs/screenshots/block2-card-mock-clips-*x*.png** is written by blindpanel/mock_clips.py.
- **docs/screenshots/mock_manifest.json** is written by blindpanel/mock_clips.py.

## Hand-authored

People write .github/, configs/ and the repository root; 8 writes with paths built at run time may land here.

## Where to start

.github/workflows/ci.yml → blindpanel/leak_guard.py → blindpanel/mock_clips.py → docs/screenshots/block1-mock-clips-*-*x*.png → scripts/capture_mock_screenshots.py

Read those in order to follow one pull request end to end.

## What this map cannot see

- 8 writes and 5 reads use paths built at run time and are not named here.
- 6 writes and 18 reads go to a path their caller passes, not to this repository.
- 3 writes go to the directory the command is run in or a path their caller passes, not to this repository.
- 1 write and 2 reads go to the directory the command is run in (configs/ and docs), not to this repository.
- Statistics confidence is low: fewer than 30 qualifying commits in the window, and fewer than 20 source files reach 10 revisions.

Regenerate with `npx --yes @dogfood-lab/atlas map`.
