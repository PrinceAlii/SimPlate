# SimPlate support matrix
Development document for R2.1 and R2.2 (task 1.6). It holds no user-facing text. A public support page is written separately and follows [UI and copy rules](UI_AND_COPY_RULES.md).
Last updated: 2027-01-01. The 2027-01-01 audit corrected iOS app observations only. No row changed status. Case definitions are in [ACCEPTANCE_MATRIX](ACCEPTANCE_MATRIX.md). Open decisions are in [decisions](decisions/README.md).

## How to read this
- **Minimum.** `unverified` means no recorded test of that minimum. `tested` means a recorded run on a named environment and date. Every minimum below is `unverified`. No row states a minimum as fact.
- **Vendor documentation.** What a vendor publishes about its own product, with source and date in [Sources](#sources). It is context for choosing a test. It is not a test, and it does not set a SimPlate minimum.
- **Observed here.** Commands run on the development Mac from 2026-12-31 and results recorded by earlier tasks, including iOS simulator builds and checks recorded in the [status handoff log](STATUS.md#handoff-log). They describe the build environment. They are not evidence for any device, browser or Windows version.
- **Next test.** The case that would move the row to `tested`, and what it needs. New cases VC-PLAT-7 to VC-PLAT-11 are defined in the acceptance matrix.
- Sources marked secondary are web search results that were not opened or were not primary. They are leads only.

## 1. Apple clients
| ID | Item | Minimum | Vendor documentation (not a test) | Observed tests | Next test |
| --- | --- | --- | --- | --- | --- |
| IOS-1 | iOS version (iPhone) | unverified | App Store Connect uploads from April 2027 must be built with the iOS and iPadOS 27 SDK and target iOS 15 or later [S1, S2]. That is a store rule for builds. It does not say which iOS versions SimPlate works on. Secondary: Xcode 27 debugs devices on iOS 17 or later only [S3]. | None on a device. The iOS app target sets a provisional iOS 17.0 deployment target that no test supports. It built and ran in the iPhone 17 (iOS 26.5) and iPad simulators on Xcode 27.3, which is not evidence for a minimum. The `SimPlateCore` package tests ran on the macOS host only (VC-CONTRACT-3). | VC-PLAT-8. A physical iPhone on the lowest iOS version the owner proposes, with the iOS app (task 3.4). |
| IOS-2 | Smallest supported iPhone | unverified | None gathered. | None. | VC-PLAT-8 and VC-FLIGHT-4. The owner names the model and supplies the device. |
| IPAD-1 | iPadOS version | unverified | Apple lists iPadOS 27 for four families, for example "iPad (9th generation and later, A16)" and "iPad Air (4th generation and later, M2 and later)". The generation numbers and chip qualifiers in that text do not agree with each other [S4]. Apple lists iPadOS 26 for the iPad (8th generation and later), iPad mini (5th generation and later), iPad Air (3rd generation and later), iPad Pro 11-inch (1st generation and later) and iPad Pro 12.9-inch (3rd generation and later) [S5]. | None. | VC-PLAT-8 on a physical iPad at the lowest iPadOS the owner proposes. |
| IPAD-2 | Oldest supported iPad (model) | unverified | Candidates for the DR-0007 decision, not a decision: the generation numbers in Apple's iPadOS 27 text start at iPad (9th generation) [S4], and the iPadOS 26 text starts at iPad (8th generation) [S5]. DR-0007 says to set it from the device available for the benchmark. | None. No physical iPad is recorded for this project. | VC-IOS-1 (tasks 1.10 and 4.6). The owner names or supplies the oldest iPad. The test opens the large fixture PDF (DR-0012) with a Pencil and live telemetry. Simulator runs do not count. |
| IPAD-3 | Apple Pencil models | unverified | Apple (page dated 2026-11-05) [S6]: Apple Pencil 1st generation works with iPad (6th to 9th generation), and with iPad (A16) and iPad (10th generation), both marked with an asterisk. Pencil (2nd generation) works with iPad mini (6th generation), iPad Air (4th and 5th generation), iPad Pro 11-inch (1st to 4th) and 12.9-inch (3rd to 6th). Apple Pencil (USB-C) needs iPadOS 17.1.1 or later. Apple Pencil Pro needs iPadOS 17.5 or later. | None. | VC-IOS-1 with the Pencil that pairs with the chosen iPad. Record which Pencil features the test used. |

## 2. Windows (SimBridge host and simulator)
| ID | Item | Minimum | Vendor documentation (not a test) | Observed tests | Next test |
| --- | --- | --- | --- | --- | --- |
| WIN-1 | Windows version for SimBridge | unverified | Windows 10 Home and Pro 22H2 support ended 2025-10-14 [S7]. Edge keeps updating on Windows 10 22H2 until at least October 2028 [S8]. Windows 11 Home and Pro in support on 2026-12-31: 25H2 to 2027-10-13, 26H1 to 2028-03-15, 26H2 to 2028-10-10. 24H2 ended 2026-10-14 [S9]. The .NET 10 supported-OS page (updated 2026-09-28) lists Windows 11 26H1, 25H2 and 24H2, and lists Windows 10 only as enterprise and IoT builds [S10]. MSFS 2020 lists Windows 10 version 1909 as its minimum [S11]. MSFS 2024 lists Windows 10 with the latest update [S12]. See O-1. | None. No Windows machine has run SimBridge or any SimPlate code. | VC-PLAT-9 (version floor) and VC-WIN-1, VC-WIN-2 (install and tray) on named Windows builds. Needs Windows machines and an owner decision on O-1. |
| WIN-2 | Processor architecture | unverified | VERIFICATION.md names x64. .NET 10 lists Windows Arm64, x64 and x86 [S10]. The MSFS 2020 SimConnect guide sets the project platform to x64 [S13]. Nothing gathered on SimConnect with Windows on Arm. | None. | VC-PLAT-1 and VC-PLAT-2 on x64. Windows on Arm stays out of scope until someone tests it. |
| WIN-3 | .NET runtime for SimBridge | unverified | .NET 10 is LTS with support to 2028-11-14. .NET 8 and 9 reached end of support on 2026-11-10 [S14]. | The `SimPlate.Contracts` projects target `net10.0`. Their tests passed on macOS 27.2.1 arm64 with .NET SDK 10.0.405 and runtime 10.0.16 (VC-CONTRACT-3, 2026-12-31). No Windows run. | `dotnet test` on Windows 11 x64, then VC-WIN-1 on a machine without developer tools. Framework-dependent or self-contained is open (DR-0005). |
| WIN-4 | MSFS 2020 build and SimConnect | unverified | The SimConnect SDK page for MSFS 2020 says out-of-process clients can be written in any .NET language using the managed calls [S13]. That page gives no minimum sim build. | None. | VC-PLAT-1 and VC-WIN-3 on installed MSFS 2020 (DR-0001). |
| WIN-5 | MSFS 2024 build and SimConnect | unverified | MSFS 2024 minimum OS and DirectX 12 from the vendor FAQ [S12]. The 2024 SimConnect page returned no content (see O-5). | None. | VC-PLAT-2 and VC-WIN-4 on installed MSFS 2024 (DR-0001). |

## 3. Browsers and laptop host
The minimum browser version is the lowest version SimPlate is tested on. The vendor column gives the host OS each vendor currently supports.
| ID | Item | Minimum | Vendor documentation (not a test) | Observed tests | Next test |
| --- | --- | --- | --- | --- | --- |
| BRW-1 | Chrome on Windows | unverified | Windows 10 and up on Intel, Windows 11 and up on Arm [S15]. The Local Network Access permission prompt shipped in Chrome 142. Chrome's guide says `ws://` to a private IP literal, `.local` or `localhost` from an `https://` page is exempt from mixed-content blocking and sits behind the permission [S16, S17]. | None. | VC-PLAT-3 and VC-PLAT-10 on Windows with internet disabled. |
| BRW-2 | Edge on Windows | unverified | Windows 10 SAC 1709 and later, and Windows 11 [S8]. Nothing gathered on Edge's Local Network Access behavior. | None. | VC-PLAT-3 and VC-PLAT-10. |
| BRW-3 | Firefox on Windows | unverified | Windows 10 or later (undated page) [S18]. A search snippet of a Mozilla support page says Firefox 153 turns on Local Network Access protection by default on desktop. The page itself did not load [S19]. | None. | VC-PLAT-5 and VC-PLAT-10. |
| BRW-4 | Chrome on macOS | unverified | macOS 13 Ventura and up [S15]. macOS 12 was supported through Chrome 150 (secondary) [S20]. | Chrome 159.0.8154.113 is installed on the dev Mac (macOS 27.2.1). Installed, not tested. | VC-PLAT-4 and VC-PLAT-10. |
| BRW-5 | Edge on macOS | unverified | macOS 13 or later for Edge 151 and newer. macOS 12 for Edge 139 to 150 [S8]. | Edge is not installed on the dev Mac. | VC-PLAT-4 and VC-PLAT-10. |
| BRW-6 | Firefox on macOS | unverified | macOS 10.15 or later (undated page) [S18]. | Firefox is not installed on the dev Mac. | VC-PLAT-4 and VC-PLAT-10. |
| BRW-7 | Safari on macOS | unverified | Safari ships with macOS. The Safari 27.2 security notes say "Available for: macOS Sequoia and macOS Tahoe". That page does not cover Safari on macOS 27 itself [S21]. A secondary report says macOS Sonoma got no Safari 27 [S22]. Nothing gathered on Safari and local network access. | Safari 27.2 is installed on the dev Mac (macOS 27.2.1). Installed, not tested. | VC-PLAT-5 and VC-PLAT-10. |
| BRW-8 | macOS version for the laptop app | unverified | Apple says macOS 27 supports Apple silicon only; macOS 26 is the last release for Intel Macs [S2]. Chrome and Edge need macOS 13 or later (rows BRW-4 and BRW-5). | None. | VC-PLAT-10 on the oldest macOS the owner proposes. |
| BRW-9 | Storage and offline APIs (service worker, IndexedDB, OPFS, quota, eviction) | unverified | None gathered. DR-0006 holds the open choice. | None. | VC-OFF-4, VC-OFF-5 and VC-WEB-1 to VC-WEB-4 per browser, and the storage spike for DR-0006. |

## 4. Build environments
`Minimum` here means the lowest tool or host version SimPlate builds and tests on. The Observed column is the only column with results.
### Windows
| ID | Item | Minimum | Vendor documentation (not a test) | Observed here | Next test |
| --- | --- | --- | --- | --- | --- |
| BLD-W1 | Windows build host | unverified | Visual Studio 2026 supports 64-bit Windows 11 and Windows Server 2019 and later. It does not support Windows 10 on Arm [S23]. Windows 11 needs a 64-bit 1 GHz two-core processor, 4 GB RAM, 64 GB storage, UEFI with Secure Boot and TPM 2.0 [S24]. Wrangler supports Windows 11 [S25]. | No Windows host. | VC-PLAT-11: clean checkout, build and test on Windows 11 x64. |
| BLD-W2 | .NET SDK | unverified | .NET 10 LTS to 2028-11-14 [S14]. | SDK 10.0.405, runtime 10.0.16 (macOS 27.2.1 arm64, 2026-12-31). | VC-PLAT-11 on Windows. |
| BLD-W3 | WPF, tray and status window projects | unverified | None gathered. | `apps/simbridge` holds only `SimPlate.Contracts` and its xUnit project. No WPF, WinForms, host or adapter project exists. | Task 2.1 creates the projects. VC-PLAT-11 builds them on Windows. |
| BLD-W4 | SimConnect and MSFS SDK | unverified | MSFS 2020 SDK page: x64 platform, Visual Studio 2019 recommended for C++ [S13]. | Not installed. | VC-PLAT-1 and VC-PLAT-2 (DR-0001). |
| BLD-W5 | Installer and signing toolchain | unverified | None gathered. DR-0005 is open. | None. | VC-WIN-1, VC-WIN-8, VC-REL-3. Needs a signing certificate. |
| BLD-W6 | Clean Windows test machine or VM | unverified | Windows 11 VMs need generation 2, 4 GB RAM, 64 GB storage, Secure Boot and a virtual TPM [S24]. | None. | VC-WIN-1. |

### Apple
| ID | Item | Minimum | Vendor documentation (not a test) | Observed here | Next test |
| --- | --- | --- | --- | --- | --- |
| BLD-A1 | Mac host | unverified | Apple: macOS 27 supports Apple silicon only [S2]. Secondary: Xcode 27 needs macOS Tahoe 26.6 or later and Apple silicon [S26]. | macOS 27.2.1 (build 26B131), Apple M5, arm64, 2026-12-31. | VC-PLAT-11 on a second Mac or CI image. |
| BLD-A2 | Xcode and Swift | unverified | From April 2027, App Store uploads need the iOS 27 SDK, which ships with Xcode 27 [S1, S2]. | Xcode 27.3 (27C47). Swift 6.4.4 (swiftlang-6.4.4.3.6). SDKs: iOS 27.3, macOS 27.3. `swift test` in `apps/ios/SimPlateCore` passed on the macOS host: 14 tests, 89 cases (VC-CONTRACT-3, 2026-12-31). The package now has 49 Swift tests, including the local matcher and calibration suites, and the 2027-01-01 handoffs record them passing (carried from the parent, not re-run here). The `SimPlate` Xcode scheme built for the iOS simulator on Xcode 27.3 (2026-12-31 and 2027-01-01). `Package.swift` uses swift-tools-version 6.0 and declares no `platforms`. The app project uses Swift language mode 5. | Declare `platforms` in `Package.swift` to match the app target once the floor is chosen (task 3.4). VC-PLAT-11 builds on a second Mac or CI image. |
| BLD-A3 | Simulator runtimes | n/a: not evidence for devices | None. | iOS 26.5 (23F73), iOS 27.0 (24A434), iOS 27.2 (24B8117), and a second iOS 27.2 runtime (24B91016s, runtime id `iOS-27-2-iPhone19-4`). No runtime older than iOS 26.5. The iOS app checks in the status handoffs ran on iPhone 17 (iOS 26.5), and on iPad Pro 11-inch (M5) and iPad (A16) (iPadOS 27.2). | A floor below iOS 26 needs a device or another runtime. Simulator results are recorded apart from device results (task 1.10). |
| BLD-A4 | Apple Developer account, signing and TestFlight | unverified | [S1]. | No account or signing identity used. | VC-REL-2. Needs an Apple Developer account. |

### Cloudflare
| ID | Item | Minimum | Vendor documentation (not a test) | Observed here | Next test |
| --- | --- | --- | --- | --- | --- |
| BLD-C1 | Node.js and npm | unverified | Wrangler runs on Node's Current, Active and Maintenance lines [S25]. Node 24 entered Maintenance on 2026-10-20 and ends 2028-04-30. Node 26 became LTS on 2026-10-28 [S27]. | Node 24.22.2, npm 11.19.1 (2026-12-31). `npm test` in `services/cloud` passed on this version only (VC-CLOUD-1 and VC-CLOUD-2). Node 22 and 26 not run. | VC-PLAT-11: run the suite on each Node line the matrix will claim. |
| BLD-C2 | Wrangler and local runtime | unverified | Wrangler supports macOS 13.5 or later, Windows 11, and Linux with glibc 2.35 or later [S25]. workerd npm binaries are tested on macOS 13.5 or later, Windows x64 and Linux glibc 2.35 or later [S28]. | Wrangler 4.177.0 read from `services/cloud/node_modules` on 2026-12-31. Miniflare 5.20261217.1 and workerd 1.20261217.1 as recorded by task 1.5 (DR-0014). Local tests ran on macOS 27.2.1 arm64 only. | VC-PLAT-11 on Windows 11 and on a Linux CI image. |
| BLD-C3 | Cloudflare account and remote resources | unverified | Environments create separate Workers named `<name>-<env>` [S29]. | No credentials. No login, deploy or remote call was made. | VC-CLOUD-3. Needs Cloudflare account credentials. |

## 5. Dev, staging and production separation
| ID | Item | Status | Evidence | Next test |
| --- | --- | --- | --- | --- |
| SEP-1 | Cloudflare configuration keeps the three environments apart: no top-level bindings, distinct worker name, D1 name and id, R2 bucket, `ENVIRONMENT` value | tested (static) | VC-CLOUD-2, `services/cloud/wrangler.jsonc` resolved by wrangler 4.177.0, passed 2026-12-31. Does not show that remote resources exist. | None for the configuration. |
| SEP-2 | Each environment's local run loads its own bindings | tested (local, Miniflare) | VC-CLOUD-1, three Worker projects of 8 tests, passed 2026-12-31. Runs in Miniflare, not on Cloudflare. | None for local runs. |
| SEP-3 | Remote D1 databases, R2 buckets and Durable Object namespaces exist separately per environment | unverified | D1 `database_id` values are placeholders. | VC-CLOUD-3. Needs Cloudflare credentials. |
| SEP-4 | Secrets are set per environment and never shared | unverified | None set. A test checks that the package holds no secret-like values or `.dev.vars` and `.env` files. | VC-CLOUD-3, then VC-OPS-1. |
| SEP-5 | Hosted web origin per environment | unverified | No routes or custom domains are configured in `wrangler.jsonc`. | VC-REL-1. |
| SEP-6 | Windows installer and update channel per environment | unverified | Not defined. Tasks 2.8 and 8.3 define it. | VC-WIN-8 and VC-REL-3. Needs a Windows machine and a certificate. |
| SEP-7 | iOS build identity and service address per environment | unverified | Not defined. The app target has the bundle identifier `com.simplate.ios` and no per-environment service address or signing identity. | Defined in tasks 3.4 and 8.2. VC-REL-2 needs an Apple Developer account. |

## 6. Open items and conflicts found
- **O-1 Windows 10.** MSFS 2020 and 2024 list Windows 10 [S11, S12]. Microsoft ended support for Windows 10 Home and Pro on 2025-10-14 [S7]. The .NET 10 supported-OS list shows Windows 10 only for enterprise and IoT builds [S10]. Visual Studio 2026 and Wrangler list Windows 11 but not Windows 10 [S23, S25]. Many MSFS players may be on Windows 10. Whether SimBridge supports Windows 10 22H2 is an owner decision. It needs VC-PLAT-9 and a decision record before any minimum is set. No change was made.
- **O-2 Apple floor.** The store rule is a target of iOS 15 or later [S1]. A secondary report says Xcode 27 debugs devices on iOS 17 or later [S3]. A floor below iOS 17 may not be testable from Xcode 27.3 on a device. The report is unconfirmed. Next: install a build from Xcode 27.3 on a device on the lowest candidate OS during VC-PLAT-8.
- **O-3 iPadOS 27 list.** Apple's iPadOS 27 page text pairs generation numbers with chip qualifiers that disagree (for example iPad Air 4th generation with M2), and secondary search results list 2020 models [S4]. The oldest-iPad choice rests on the owner's device, not on this list.
- **O-4 Case numbering.** `requirements.md` R2 names VC-PLAT-1 to VC-PLAT-6. This task adds VC-PLAT-7 to VC-PLAT-11 in the acceptance matrix only. `requirements.md` was not edited.
- **O-5 Sources that gave no usable text.** Apple's Xcode 27 release notes and Xcode system requirements pages (the requirements page showed Xcode 16.4 as its newest entry). The Firefox support page on local network access (blocked by a challenge page). The MSFS 2024 support article (HTTP 403). The MSFS 2024 SimConnect page (HTTP 404). Apple's PencilKit and PDFKit pages (no text returned). Items that depend on them have no vendor documentation here.

## 7. Sources
All pages were fetched or searched on 2026-12-31. "Page date" is what the page shows. Primary means the vendor's own page.
| ID | Source | Page date | Kind |
| --- | --- | --- | --- |
| S1 | Apple, [Submitting to the App Store](https://developer.apple.com/app-store/submitting/) | none shown | primary |
| S2 | Apple Developer news, [App Store submissions now open for the latest OS releases](https://developer.apple.com/news/?id=k1mtkt1k) | 2026-09-09 | primary |
| S3 | [Xcode 27 release write-up (Blake Crosley)](https://blakecrosley.com/blog/xcode-27-release), search snippet only | 2026 | secondary |
| S4 | Apple Support, [How to download iPadOS 27](https://support.apple.com/en-us/148850) | 2026-09-16 | primary |
| S5 | Apple Support, [How to download iPadOS 26](https://support.apple.com/en-us/123706) | 2025-09-17 | primary |
| S6 | Apple Support, [Apple Pencil compatibility](https://support.apple.com/en-us/108937) | 2026-11-05 | primary |
| S7 | Microsoft Learn, [Windows 10 Home and Pro lifecycle](https://learn.microsoft.com/en-us/lifecycle/products/windows-10-home-and-pro) | 2024-09-17 | primary |
| S8 | Microsoft Learn, [Microsoft Edge supported operating systems](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-supported-operating-systems) | 2026-11-09 | primary |
| S9 | Microsoft Learn, [Windows 11 Home and Pro lifecycle](https://learn.microsoft.com/en-us/lifecycle/products/windows-11-home-and-pro) | 2026-09-29 | primary |
| S10 | dotnet/core, [.NET 10.0 supported OS versions](https://github.com/dotnet/core/blob/main/release-notes/10.0/supported-os.md) | 2026-09-28 | primary |
| S11 | Microsoft Flight Simulator Support, [PC requirements](https://flightsimulator.zendesk.com/hc/en-us/articles/360013463459-Minimum-Recommended-and-Ideal-PC-requirements-for-Microsoft-Flight-Simulator) (MSFS 2020) | 2026-12-23 | primary |
| S12 | flightsimulator.com, [Microsoft Flight Simulator 2024 FAQ](https://www.flightsimulator.com/microsoft-flight-simulator-2024-faq/) | none shown, launch-era text | primary |
| S13 | MSFS SDK docs, [SimConnect SDK](https://docs.flightsimulator.com/html/Programming_Tools/SimConnect/SimConnect_SDK.htm) (MSFS 2020) | none shown | primary |
| S14 | Microsoft, [.NET support policy](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core) | 2026-12-08 | primary |
| S15 | Google, [Chrome system requirements](https://support.google.com/chrome/answer/95346?co=GENIE.Platform%3DDesktop&hl=en) and [Chrome Enterprise OS support](https://support.google.com/chrome/a/answer/7100626) | none shown | primary |
| S16 | Chrome for Developers, [New permission prompt for Local Network Access](https://developer.chrome.com/blog/local-network-access) | 2025-06-09, updated 2025-09-29 | primary |
| S17 | Chrome for Developers, [Local network access guide](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access) | none shown | primary |
| S18 | Mozilla, [Firefox system requirements](https://www.firefox.com/en-US/firefox/system-requirements/) | none shown | primary |
| S19 | Mozilla Support, [Control personal device and local network permissions in Firefox](https://support.mozilla.org/en-US/kb/control-personal-device-local-network-permissions-firefox), search snippet only | 2026 | primary, not opened |
| S20 | Chrome help community post on macOS 12 support, search snippet only | 2026 | secondary, not opened |
| S21 | Apple Support, [About the security content of Safari 27.2](https://support.apple.com/en-us/149527) | released 2026-10-26, entries updated 2026-12-14 | primary |
| S22 | The Mac Observer, [macOS Sonoma left out of September 14 updates](https://www.macobserver.com/news/macos-sonoma-left-out-apple-september-14-security-updates/), search snippet only | 2026-09 | secondary |
| S23 | Microsoft Learn, [Visual Studio 2026 system requirements](https://learn.microsoft.com/en-us/visualstudio/releases/2026/vs-system-requirements) | 2026-04-01 | primary |
| S24 | Microsoft Learn, [Windows 11 requirements](https://learn.microsoft.com/en-us/windows/whats-new/windows-11-requirements) | 2026-07-21 | primary |
| S25 | Cloudflare, [Install and update Wrangler](https://developers.cloudflare.com/workers/wrangler/install-and-update/) | 2026-11-30 | primary |
| S26 | MacYou, [Xcode 27 system requirements](https://macyou.co/xcode-system-requirements), search snippet only | 2026 | secondary |
| S27 | Node.js, [release schedule](https://raw.githubusercontent.com/nodejs/Release/main/schedule.json) | none shown | primary |
| S28 | Cloudflare, [workerd README](https://github.com/cloudflare/workerd/blob/main/README.md) | none shown | primary |
| S29 | Cloudflare, [Wrangler environments](https://developers.cloudflare.com/workers/wrangler/environments/) | none shown | primary |

## 8. Summary
39 rows in sections 1 to 5. 36 are `unverified`: IOS-1, IOS-2, IPAD-1 to IPAD-3, WIN-1 to WIN-5, BRW-1 to BRW-9, BLD-W1 to BLD-W6, BLD-A1, BLD-A2, BLD-A4, BLD-C1 to BLD-C3, SEP-3 to SEP-7. Two are `tested`: SEP-1 (static) and SEP-2 (local). Both cover configuration separation, not a version minimum. One has no minimum to verify: BLD-A3 (simulator runtimes).
