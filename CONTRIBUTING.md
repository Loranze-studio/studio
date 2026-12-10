# Contributing
Thanks for helping. A few rules keep Loranze easy to work on:

1. **Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first.** Every part has one job.
2. **Formats are contracts.** Changing the project format or the bridge protocol means updating the docs and bumping
   the version in the same change.
3. **No reference media.** Never commit frames, clips or traces from other people's videos. A style is described in
   words and proven with our own renders.
4. **Assets:** CC0, or your own work. Add a line to NOTICE.md for anything new.
5. **Tests:** `pnpm typecheck` (strict TypeScript: the studio) and `pnpm test` (Python: the core, and the bridge in a
   real, hidden Blender, found by `scripts/get_blender.py`).
6. **No secrets.** Keys come from the user's keychain or environment, never from files in the repo.

By contributing you agree your work is licensed GPL-3.0-or-later.
