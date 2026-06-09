# Credits

**agentlings** is a derivative work built on top of
[**claude-pet**](https://github.com/IMMINJU/claude-pet) by **IMMINJU**, used and
redistributed under the MIT License.

The original project provides the core desktop‑pet engine: the Tauri 2 shell, the
Claude Code hook bridge, the per‑session state machine, the animated character
rendering, and the bundled `default` / `cat` / `fruits` themes. All of that is
IMMINJU's work and remains under their copyright — see [LICENSE](./LICENSE).

## What agentlings adds / changes

- Generic, project‑agnostic session labels (the folder name of each session's cwd)
- A unified native right‑click menu with two extra actions:
  - remove a single pet from the list
  - bring every open VS Code window to the front (`focus_all_vscode`, Windows)
- Rebranding and de‑coupling from any specific workspace layout
- Project name, identifiers, and packaging for independent distribution

If you like agentlings, please also star the upstream project — it is the
foundation everything here is built on: <https://github.com/IMMINJU/claude-pet>
