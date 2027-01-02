# SimPlate agent instructions

Read and follow [UI and copy rules](docs/UI_AND_COPY_RULES.md) before drafting, implementing, or reviewing any user-facing text or interface. This standard is mandatory across iOS, laptop web, Windows SimBridge, the connector, the installer, and public-facing materials. Apply it to backend changes that can affect displayed text or states, too.

For iOS interface work, use the shared components in the [design system](docs/DESIGN.md). For web interface work, use the [web design system](docs/DESIGN_WEB.md). Extend a shared component before writing a second version of it. Agent skills for SwiftUI and accessibility are in [.agents/skills](.agents/skills/README.md); project rules win over them.

Keep product behavior aligned with the [product specification](docs/PRODUCT_SPEC.md) and [workspace design](docs/UX_SPEC.md). These documents define behavior. Write user-facing copy for the actual task and state, using the copy standard.

For any affected surface, complete the review in the standard and record what you inspected and what remains unverified. A code search alone does not replace a rendered review. Fix rule violations in the changed surface before marking the UI or copy review complete.
