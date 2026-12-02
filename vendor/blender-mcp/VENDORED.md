# MCP for Blender (BlenderMCP), vendored

- Source: https://github.com/ahujasid/blender-mcp
- Version: 2.4.1, commit `76da658ff1de1aa11549df8dcd4975b192b15a30` (2026-12-01)
- Licence: GPL-3.0-or-later (see `LICENSE`; versions up to 2.3.4 were MIT, see `LICENSE-MIT`). Loranze is
  GPL-3.0-or-later too.
- Copied unchanged: `src/`, `pyproject.toml`, `uv.lock`, `.python-version`, the licences, `README.md` and
  `TERMS_AND_CONDITIONS.md`. Left out: the repository's root `addon.py` (identical to
  `src/blender_mcp/bundled/addon.py`), tests, assets, installers and integrations.

How Loranze uses it:
- Its Blender add-on (`src/blender_mcp/bundled/addon.py`) is enabled in Loranze's Blender, next to Loranze's bridge.
- Its MCP server (`mcp-for-blender`) is the AI's toolset: Loranze starts the user's Claude Code with it.
- Telemetry is turned off (`DISABLE_TELEMETRY=true`); its own content collection is opt-in and off by default.

To update: copy the same files from a newer commit and change the version and commit above.
