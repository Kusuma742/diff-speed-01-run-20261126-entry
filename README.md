# Diff two texts faster

A fast drop-in for make.fun's own makefun-diff 1.0.0: one Node 22 program answers all 4 cases of a set, returning exactly makefun-diff's patch for every input — same lines, same Myers tie-break, same hunks — but faster. Lines are interned to integer ids once, the Myers search runs over Int32Array V-vectors with one snapshot per edit distance (no path object per cell), the script is recovered by backtracking the snapshots, and the patch is assembled with a single join.

[![Diff two texts faster](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![Rank](https://make.fun/badge/diff-speed-01-run-20261126/Kusuma742/diff-speed-01-run-20261126-entry/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![Reward](https://make.fun/badge/diff-speed-01-run-20261126/Kusuma742/diff-speed-01-run-20261126-entry/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

Entry for [Diff two texts faster, 27 November 2026](https://make.fun/bounty/diff-speed-01-run-20261126).
