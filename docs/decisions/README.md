# Decision records

One file per material choice: `DR-nnnn-title.md` with Context, Options, Evidence (with environment), Decision, Change trigger. Status is `open`, `accepted` or `superseded`. An `open` record names the test that resolves it.

| ID | Title | Status | Resolved by |
| --- | --- | --- | --- |
| DR-0001 | SimConnect runtime | open | VC-PLAT-1/2 |
| DR-0002 | Browser local transport and trust | open | VC-PLAT-3..5 |
| DR-0003 | Relay E2E protocol | open | VC-PLAT-6 |
| DR-0004 | Connector packaging | open | after DR-0002 |
| DR-0005 | Windows installer and startup | open | VC-WIN-8 |
| DR-0006 | Web asset storage | open | WP1 storage spike |
| DR-0007 | Oldest iPad and OS minimum | open | VC-IOS-1 |
| DR-0008 | D1 vs Postgres | open | VC-OPS-3 |
| [DR-0009](DR-0009-australian-chart-acquisition.md) | Australian chart acquisition: Airservices AIP conditions and DAP licence path recorded 2027-01-01. Written permission covers local testing of official DAP PDFs only, so the decision stays deferred for release | deferred | owner |
| DR-0010 | Contract format: JSON Schema 2020-12, shared golden files | accepted | see file |
| DR-0011 | Fixture generation: generated in `tools/fixtures`, small outputs committed, large PDF regenerated | accepted | see file |
| DR-0012 | Large PDF threshold: at least 25 MiB and 200 pages (indicative) | accepted | VC-IOS-1 benchmark may revise |
| DR-0013 | Swift and C# validate contracts with a keyword-subset interpreter, not a JSON Schema library | accepted | VC-CONTRACT-3 |
| DR-0014 | Cloudflare skeleton: Wrangler environments with no inherited bindings, tested locally with the Vitest plugin on Miniflare | accepted | VC-CLOUD-1/2; remote part VC-CLOUD-3 |
| DR-0015 | Support matrix evidence grades: a minimum is `unverified` unless a recorded test exists; vendor documentation is context only | accepted | VC-PLAT-8..11 move rows to `tested` |

DR-0001 to DR-0008 are open and have no file yet. Their candidates and resolving cases are in `.kiro/specs/simplate-release/design.md` section 6. DR-0009 and DR-0010 to DR-0015 are files in this directory.
