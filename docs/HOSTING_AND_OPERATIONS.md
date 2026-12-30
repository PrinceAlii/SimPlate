# SimPlate hosting cost comparison

Pricing snapshot for December 30, 2026. Amounts are in USD per month before tax and credits. These are public list prices and workload illustrations. Australian availability, rates, latency and actual relay capacity still need verification.

## Hosting decision

Use Workers Static Assets for the React build, a TypeScript Worker for catalog, pairing and sync HTTP APIs, Durable Objects for the opt-in WebSocket relay, D1 for catalog and user sync data, and R2 for permitted chart and map packs. Use Queues for asynchronous provider ingestion where useful. Keep CPU-heavy PDF or GIS transforms in a Cloudflare Container if ordinary Worker limits are too low. Windows SimBridge remains C#/.NET, and offline client storage and LAN pairing remain client and bridge responsibilities.

D1 fits indexed airport, region, procedure and edition lookups and simple coordinate bounding boxes. Revisit the database if the product needs precise geometry intersections or broader spatial joins in catalog queries. Cloudflare Hyperdrive can connect Workers to PostgreSQL/PostGIS from a separate database provider. Include optional account sign-in and recovery in the design since the database does not supply those features by itself. Device-only remote pairing is independent of the sync account.

Cloudflare hosts the core services. Amazon Bedrock remains the approved optional PDF matching provider, called from the backend. External chart, simulator and weather integrations keep their own providers.

Budget from the $5 Workers Paid minimum, plus any metered relay, database, storage and container usage as applicable. The relay model below remains useful. No load, spatial query, or heavy processing benchmarks have been run.

[Workers and web apps](https://developers.cloudflare.com/use-cases/web-apps/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) · [Hyperdrive](https://developers.cloudflare.com/hyperdrive/) · [Workers pricing and Containers](https://developers.cloudflare.com/workers/platform/pricing/)

## Alternatives considered

The earlier options included a fixed-price Linux VM for the .NET API and relay and a managed relay with a separate Postgres and API host. The provider comparison below records the alternatives and their cost drivers.

| Candidate | Ongoing price signal | SimPlate fit and cost driver |
| --- | --- | --- |
| Cloudflare | Workers Paid $5 minimum. Durable Objects and R2 have free allowances. R2 does not charge for its direct egress. | Static web, object delivery, and session relay. Frequent telemetry can keep each relay object active. Workers and Durable Objects require a separate service implementation from ASP.NET Core. D1 is SQLite, so retain Postgres if relying on PostGIS. [Workers](https://developers.cloudflare.com/workers/platform/pricing/) · [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [R2](https://developers.cloudflare.com/r2/pricing/) |
| Vercel | Hobby $0 for personal, non-commercial use. Pro starts at $20. | Suitable for front-end delivery. WebSockets close at the function duration limit. Price retained session state separately and account for periodic reconnects. [Plans](https://vercel.com/pricing) · [WebSockets](https://vercel.com/docs/functions/websockets) |
| Supabase | $0 free tier with inactivity pause. Pro $25 for one included Micro project. | Postgres, PostGIS, auth and optional sync. Treat Realtime broadcast as a separately metered relay candidate and model fan-out. [Pricing](https://supabase.com/pricing) |
| Firebase | Spark no-cost quotas and Blaze usage billing. | Auth and offline document sync are attractive, but Firestore changes the proposed relational model. Keep high-rate telemetry out of durable chart and workspace writes. [Pricing](https://firebase.google.com/pricing/) |
| Google Cloud | Cloud Run usage-based with free allowance. Database, object storage and transfer are separate. | Runs ASP.NET Core. An instance with an open WebSocket is billed as active. Consolidate sessions per instance and plan reconnects at request timeout. [Cloud Run pricing](https://cloud.google.com/run/pricing) · [WebSockets](https://cloud.google.com/run/docs/triggering/websockets) |
| AWS | Lightsail public IPv4 Linux VMs list $7 for 1 GB and $12 for 2 GB. | Fixed-cost .NET API and relay candidate. Add backups, storage, and database separately. Bedrock credits and usage stay separate. [Lightsail pricing](https://aws.amazon.com/lightsail/pricing/) |
| Azure | Container Apps Consumption includes monthly CPU, memory, and request grants. | Runs ASP.NET Core with managed ingress. Measure long-lived connection behavior and replica use. Postgres, blob storage and egress are separate. [Container Apps pricing](https://azure.microsoft.com/en-us/pricing/details/container-apps/) |
| DigitalOcean | Basic Droplets list from $4. | Alternative fixed VM host. Price adequate RAM, backups and region for the actual API and relay. [Droplets](https://www.digitalocean.com/pricing/droplets) |
| Neon, Render, Oracle Cloud | Neon has a quota-limited free Postgres tier. Render has free static hosting and constrained free services. Oracle lists Always Free compute. | Neon is a database option, not a relay. Render free compute is for preview. Oracle merits a check if regional capacity and free-instance operating conditions meet the uptime target. [Neon](https://neon.com/pricing) · [Render](https://render.com/docs/free) · [Oracle](https://www.oracle.com/cloud/free/) |

## Relay and delivery cost model

Illustrative workloads of 100, 1,000 and 10,000 pair-hours per month at 5 updates per second, one viewer, and 250 bytes per update. They produce 1.8M, 18M and 180M incoming updates and roughly 0.45, 4.5 and 45 GB outbound payload respectively. The estimate excludes protocol overhead and reconnects. The VM comparison also needs peak concurrent sessions, not just monthly hours.

Cloudflare Workers Paid example with one 128 MB Durable Object per pair, continuously billable during the active session, and the published 20:1 incoming message factor: approximately $5, $5.76 and $58.80 per month for the three workloads. The estimate includes the $5 plan minimum and published included quotas, excludes other traffic, and treats 128 MB as 0.128 GB following Cloudflare's examples. Hibernation and a lower remote update cadence may reduce the bill, subject to measurement and acceptable display behavior. A 2 GB Lightsail VM lists at $12 before backups or database. Its capacity at these workloads is unverified. [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [Lightsail pricing](https://aws.amazon.com/lightsail/pricing/)

Estimate downloads separately. A 50 MB permitted pack downloaded 1,000 times is about 50 GB of asset transfer. R2's direct egress price favors that workload, while data stored, requests and any network products in front of R2 still need a budget. Keep local charts private and route telemetry only while a remote viewer is authorized.

## Launch workload estimate

No launch traffic forecast is available. The middle case is a working assumption, with the low and high cases showing sensitivity. Prices in USD per month before tax and credits.

| Monthly assumption | Low | Expected planning case | High |
| --- | ---: | ---: | ---: |
| Active pilots | 250 | 1,000 | 5,000 |
| Remote telemetry participation and hours per remote pilot | 10% × 4h | 15% × 6h | 20% × 10h |
| Remote pair-hours | 100 | 900 | 10,000 |
| Chart/map packs downloaded at 50 MB each | 250 | 1,000 | 10,000 |
| R2 Standard stored assets | 10 GB | 25 GB | 100 GB |
| Bedrock-assisted matches | 100 | 500 | 5,000 |
| Modeled Workers and relay total | $5.00 | $5.18 | $58.80 |
| R2 storage above included allowance at the 2027 rate | $0.00 | $0.28 | $1.67 |
| Bedrock illustration | $0.23 | $1.13 | $11.25 |
| **Modeled subtotal** | **$5.23** | **$6.59** | **$71.72** |

Relay assumes one 128 MB object per active pair billed continuously, one viewer, and 5 updates/sec. Assumes R2 operations, D1, HTTP API and queue activity stay within applicable included usage, and uses direct R2 egress. Bedrock amounts use placeholder rates of $1 per million input and $5 per million output tokens, with 1,500 input and 150 output tokens per match. Replace with chosen model and regional pricing. Domain, transactional email, paid provider data, taxes, extra logging/compute and any heavy ingestion containers are outside the subtotal.

**Launch target: A$15/month** for recurring hosting and inference before credits. At the RBA reference rate of US$0.6493 per A$1 on December 30, 2026, the target is about US$9.74. The expected US$6.59 subtotal is about A$10.15, leaving A$4.85 for items outside the model and currency movement. The high case is about A$110.46. Measure actual invoices, track relay pair-hours and billed duration, and review cost when projections approach the target. Alert the project owner when forecast recurring spending approaches A$15. Keep hosted services running. Track the combined Cloudflare and AWS cost before credits in AUD, and use the alert to prompt a cost review. [RBA exchange rates](https://www.rba.gov.au/statistics/frequency/exchange-rates.html)

[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/) · [Bedrock pricing](https://aws.amazon.com/bedrock/pricing/)

## Verify before deployment

Model the total recurring bill for low, expected and high load in the Australian region. Include database and backups, restore ownership, asset delivery, relay compute, logging and Bedrock. Track peak viewers, connected pair-hours, update cadence and provider-billed duration. Confirm free-plan commercial eligibility and quota behavior. Do not count promotion credits in the recurring baseline.
