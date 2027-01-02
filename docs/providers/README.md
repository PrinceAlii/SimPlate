# Provider terms records

One record per online provider (R15.5, task 7.1, VC-PROV-1). A client enables a provider only after its record exists and the open items under Enablement are closed.

**How each record was made.** The pages were read without an account, key, registration, sign-in or any project or personal information. Each claim ends with `Source:` and `Read:` (the date the page was read). A claim that could not be read says **Not confirmed**. A source that is not the provider's own page is marked as secondary. Read dates use the development machine's date.

**Re-check.** Terms change. Re-read the sources before a release build and when a provider announces a change. The Read dates show which claims are old.

| Record | Adapter in `services/providers` | Status |
| --- | --- | --- |
| [OpenFreeMap](openfreemap.md) | none yet | Terms read in full. Usable online. Offline packs limited. |
| [openAIP](openaip.md) | none yet | Licence name and API terms not confirmed. Needs an account. |
| [Weather](weather.md) | yes | Quota read. Terms and attribution not confirmed. Browser calls not permitted. |
| [VATSIM](vatsim.md) | yes | Feed format and cadence read. Terms not confirmed. |
| [IVAO](ivao.md) | yes | Feed format read. Terms not confirmed. |
| [SimBrief](simbrief.md) | none yet | Import endpoint and usage limit read. Terms not confirmed. |

Each record uses the same headings: Terms, Quota, Credentials, Attribution, Offline, Enablement.
