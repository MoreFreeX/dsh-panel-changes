English | [简体中文](README.zh.md)

# dsh-panel-changes

Two right-sidebar panels for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) that answer one question — **what did this session actually produce?** — without making you read a code diff.

![The right Sidebar's add menu, with Session artifacts and File changes at the top](docs/panel-menu-full.png)

## Why

DSH's right sidebar ships a workspace file tree. That is enough when a workspace holds one project with a few dozen files. It stops being enough when several sessions share one workspace, or when a folder accumulates a hundred generated images: finding "the file I just made" turns into scrolling and guessing.

Code-review plugins are the other common answer, but they are built for reviewing a diff. When the thing you generated is a screenshot, a chart, or an export, a unified diff of its bytes tells you nothing.

## What you get

Two tabs in the right sidebar, both opened from the `+` menu shown above.

### Session artifacts

![The Session artifacts tab listing a file this session produced, with a 新 badge](docs/session-artifacts-full.png)

**Everything this session has produced**, deduplicated by path, newest first. Sessions that share one workspace never see each other's files.

### File changes

![The File changes tab showing the latest turn, its time, and the file it touched](docs/file-changes-full.png)

Only the **latest turn that changed files**, with the turn number and time. If this turn touched one image out of ten, you see that one image.

Both are drawn with DSH's own `sidebar.files.tree` factory, the same component behind the built-in **Files** tab. Row height, file-type icons, indentation, hover behaviour, and directory expansion are therefore identical, not imitated. The only addition is a small badge at the end of each row:

| Badge | Meaning |
|---|---|
| 新 | created this turn |
| 改 | modified this turn |
| 删 | deleted this turn |

Clicking a row opens **DSH's native preview**. A PNG shows as an image, a Markdown file renders, a text file shows as text. Deleted files are listed but not clickable.

## Install

From GitHub:

```sh
dsh plugin add github:MoreFreeX/dsh-panel-changes
```

Or in the DSH app: **Plugins → Add plugin**, enter `github:MoreFreeX/dsh-panel-changes`, then reload the page once (`Ctrl+R` / `Cmd+R`) and pick the new tabs from the `+` menu of the right sidebar.

## How it works

Instead of a git baseline or a listener on file-writing tools, the plugin **snapshots the session's working directory when a turn starts and again when it ends**, then diffs the two snapshots by modification time and size.

That choice matters: files produced by shell commands, scripts, screenshot tools, or builds are recorded just like files written through DSH's own file tools. **No git repository is required.**

Records are written to `~/.dsh/artifact-changes/<sessionId>.json`, so they survive a restart, and they are kept **per session** — several sessions sharing one workspace never see each other's files.

## Requirements

- DeepSeek Harness **0.2.2-rc.5** (the version this was built and tested against)
- Node.js 20 or newer

## Limitations

- **Recording starts after installation.** Turns that ran before the plugin existed are not backfilled; the panels show nothing for them.
- **Only the session's working directory is watched.** Files written elsewhere on disk are not recorded.
- **UI copy is Chinese only** for now (the panels, badges, and empty states).
- **Built on internal DSH APIs** — `ctx.sidebarRightTabs`, the `sidebar.files.tree` factory, and the `turn/start` / `turn/end` session events. These are not a stable public contract, so a DSH upgrade may require an update to this plugin.
- Deleted files stay listed (marked 删) but cannot be opened.

## Layout

| Path | Role |
|---|---|
| `index.js` | Host half: turn hooks, snapshots, records, HTTP routes |
| `lib/snapshot.js` | Snapshot and diff helpers |
| `client.js` | Browser half: the two tab types and their bodies |
| `cordis.patch.yml` | Bundle patch that mounts the host row |
| `locale/` | Plugin metadata for the Plugins page |

## License

MIT © MoreFreeX
