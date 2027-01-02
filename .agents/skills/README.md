# Agent skills

Third-party guidance for coding agents. `.claude/skills` and `.kiro/skills` link to these copies.

Project rules win over a skill. In particular:

- [UI and copy rules](../../docs/UI_AND_COPY_RULES.md) decide all user-facing text and states.
- [Design system](../../docs/DESIGN.md) decides which shared components to use.
- The iOS deployment target is 17.0.
- Do not add `View.if`-style helpers, even where a skill's example shows one.
- Do not restructure existing files only to match a skill.
- Ask before adding a dependency.

| Skill | Source | Commit | Licence |
| --- | --- | --- | --- |
| `swiftui-pro` | https://github.com/twostraws/SwiftUI-Agent-Skill | f2920b63995263f57b3e198674e89a602efba6d2 | MIT, `swiftui-pro/LICENSE` |
| `ios-accessibility` | https://github.com/dadederk/iOS-Accessibility-Agent-Skill | dcc3a36ce1d0099341d545c1af4eb5a8c989bf66 | MIT, `ios-accessibility/LICENSE.txt` |

Only the Markdown and licence files are copied. Agent metadata and icons are left out.

Xcode 27 also ships Apple's skills. They are not copied into this repository. To read them locally, export them to a folder outside it:

```sh
xcrun mcpbridge run-agent skills export --output-dir <folder>
```
