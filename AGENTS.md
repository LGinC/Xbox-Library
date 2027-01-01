# Repository instructions

When a task contains clear, narrowly scoped, repeatable subtasks that can be completed independently, delegate those subtasks to the `luna_worker` custom agent. Do not delegate work that requires broad architectural judgment or tight coordination with the main task. The main agent remains responsible for planning, integration, and final verification.

<!-- CODEGRAPH_START -->

## CodeGraph

In repositories indexed by CodeGraph (a `.codegraph/` directory exists at the repo root), reach for it BEFORE grep/find or reading files when you need to understand or locate code:

- **MCP tool** (when available): `codegraph_explore` answers most code questions in one call — the relevant symbols' verbatim source plus the call paths between them, including dynamic-dispatch hops grep can't follow. Name a file or symbol in the query to read its current line-numbered source. If it's listed but deferred, load it by name via tool search.
- **Shell** (always works): `codegraph explore "<symbol names or question>"` prints the same output.

If there is no `.codegraph/` directory, skip CodeGraph entirely — indexing is the user's decision.
<!-- CODEGRAPH_END -->

## List scrolling regression requirement

For every new or changed list, read and follow [the scrolling regression guide](docs/scroll-rendering.md) before implementation. This also applies to changes in shared row components, parent scroll containers, pagination, asynchronous row content, and NSH/runtime upgrades that can affect existing lists.

- Identify every affected list and its scroll container. For long or scrollable lists, add or extend a regression test using enough data to scroll beyond the initial viewport; exercise real scroll input, not only data loading or a load-more button. For fixed short or non-virtualized lists, mark pagination/recycling checks as inapplicable where appropriate and verify scrolling/clipping in the containing page.
- Verify continuous downward scrolling, scrolling back up, recycled row identity, and visible content without blank gaps. For paginated lists also verify append position, deduplication, loading/failure/retry, and end-of-data behavior. Cover variable row heights and the affected narrow-screen/font-scale layouts.
- Run the relevant automated tests and native rendering tests on supported targets. For lists available on Windows, reproduce continuous mouse-wheel scrolling in the development app started with `scripts/nsh.ps1 run`; for lists exclusive to another platform, verify its native scrolling input instead. Headless data/layout assertions alone do not establish that native painting is correct. Check other affected platforms when available.
- In the handoff or PR, record affected lists, runtime/target, test commands and results, native scrolling observations, and any unverified platform/scenario. If native verification is unavailable, report the blocker and leave that verification explicitly pending; do not describe the list as fully verified.
- Keep the regression tests when fixing the issue. Extend the guide when a new cause is confirmed; do not mask a failure with forced remounts, decorative transforms, or blanket removal of virtualization.
