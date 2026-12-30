# SimPlate UI and copy rules

**Required.** These rules apply to anything a pilot can see or hear from SimPlate, including app screens, the Windows tray and installer, the connector, accessibility labels, notifications, emails, public pages, and user-facing documentation. Apply them to happy paths and to loading, empty, offline, error, and recovery states.

## What SimPlate should feel like

Make the current flight legible at a glance. On iPad and laptop the open plate gets the most space. Route, chart shortcuts, and telemetry stay close enough to use without losing the plate. On iPhone, give the active pane room and return the pilot to their prior view. Let the chart and map carry the visual detail. Use color, motion, and emphasis to show information or support an action.

## Copy

- **Make the interface self-explanatory by design.** Use placement, grouping, visible controls, previews, and state changes to show how it works. Do not add on-screen paragraphs that explain the screen, describe the layout, list its capabilities, or walk the pilot through an obvious action. If normal use needs an explanation, improve the interaction first. Put optional walkthroughs and technical details in Help.
- **Default to labels and state.** Use the shortest accurate label, value, or status that lets the pilot proceed. Add a brief sentence only when a consequence, required disclosure, unusual constraint, or recovery step cannot be communicated clearly by the interface alone. Preserve accessible names, legends, required notices, and actionable errors.
- **No eyebrows.** Omit decorative overlines, kickers, and category labels above headings, including tiny tracked uppercase labels. Keep useful standalone labels for inputs, instrument readouts, map legends, source attribution, and actual statuses. A heading names the screen or task.
- **No prompt or spec copy.** Requirements, user stories, mockup instructions, acceptance criteria, task IDs, and descriptions of where to place content belong in development documents. Write the public string from the pilot's point of view using the state the software actually knows. Use approved product terminology and required notices.
- **Give every string a job.** Keep text that helps a pilot identify, decide, act, recover, or understand a consequence. Delete content that merely repeats the heading, button, icon, chart, or nearby status. Skip greetings, filler introductions, motivational empty states, feature slogans inside tools, and promotional language in errors or settings.
- **Use ordinary words and operational terms.** Prefer short sentences, active voice, sentence case, and specific verbs. Use terms pilots already know, such as plate, runway, and approach. Explain unfamiliar abbreviations at the point of need. Preserve standard aeronautical casing for ICAO identifiers, SID, STAR, METAR, and similar identifiers. Avoid buzzwords, vague adjectives, canned contrasts, repetitive three-part slogans, decorative punctuation, emoji chrome, and exclamation marks for routine feedback.
- **Name the action and consequence.** Use labels such as “Download charts”, “Locate PDF”, and “Revoke remote access”. Reserve “Continue” for a genuinely unambiguous next step. Identify destructive actions and which data they affect. Keep labels and accessible names consistent. Use sentence punctuation for complete messages and omit trailing periods on short labels.
- **Tell the truth about state.** Distinguish a paused simulator, stale telemetry, a disconnected bridge, missing chart files, and an offline feed. Show age, source, edition, or coverage where they change a decision. Use definitive success language only after the operation succeeds. Show a recovery action if one is available and keep progress accurate. Never invent data, imply a stale aircraft is live, or imply approval for real-world navigation.
- **Write and proof in context.** Read the copy next to the actual controls, then check longer values, resizing, and assistive output. Preserve user-provided filenames, imported labels, provider names, and supplied content as data. Keep domain terms, units, dates, and localised formats consistent.

### SimPlate examples

| Situation | Reject | Use |
| --- | --- | --- |
| Chart strip has a missing approach plate | “PROCEDURE INTELLIGENCE” plus “Unlock your chart” | “ILS RWY 34L” with “Find or import plate” |
| Map download is still running | “Your offline experience is almost ready” | “Charts ready” and “Basemap downloading” |
| Simulator has stopped sending updates | “Something went wrong” or “Connection degraded” | “Aircraft position is 8 seconds old” when the measured age is 8 seconds |
| The matching private PDF is absent | “Annotation hydration pending” | “Notes saved. Locate the original PDF to view them.” |
| A provider has a newer edition | “New look ahead!” or a modal that interrupts reading | “New edition available” with “View edition” |
| Local filename rules leave several valid candidates | “AI-powered procedure intelligence” | “Suggest a match”, plus a concise disclosure before sending selected details to Bedrock |

## Keep internal material out of the product

- **Never render prompts, model instructions, raw model text, chain-of-thought, tool output, debug logs, stack traces, provider error payloads, or planning content as product copy.** This includes tooltips, screen-reader announcements, notifications, exported documents, and fallback strings. Developer diagnostics belong behind their intended access boundary. A safe support reference code can appear when it helps recovery.
- Keep system prompts, secrets, and internal fixtures out of client bundles, static assets, localizations, and user-visible error payloads. Keep secrets and authorization logic outside prompts.
- For Bedrock matching, accept only the expected structured result. Validate suggested IDs against the allowed candidates and render the existing chart and procedure data with authored UI strings. Never show model-generated rationale as interface copy. If the result is unusable or the service fails, use an authored message and offer manual linking. Keep the pilot’s confirmation in the flow.
- Treat imported filenames, metadata, network data, and annotations as untrusted content. Render them as text or validated data with their source context. Never interpret them as product instructions or executable markup.
- Keep test placeholders, fake data, and synthetic screenshots out of production paths. Clearly label a deliberate demo where users can access one. Check failure responses as carefully as success responses.

## Visual design

- **Use the workspace, not a template.** Design around a real route, plate, and aircraft state. Use lists, tables, panes, or toolbars where the task calls for them. Avoid a wall of equal-weight cards, nested card stacks, bento grids as a default, oversized app heroes, and repeated icon-title-description blocks. Give each view one clear focus with secondary actions in context.
- **Keep decoration out of the instruments.** No decorative gradient text, glow, glass panels, neon shadows, blobs, grid washes, fake control markings, animated decoration, or ornamental pills and badges. Use pills and chips when they function as a filter, selection, or state. Aviation chart symbology, map layers, and functional graph gradients keep their real meaning.
- **Keep one coherent visual system.** Use shared type roles, spacing and component tokens where available. Keep icons from a consistent family with consistent stroke and optical size. Use platform conventions for common controls and respect native input and window behavior. Keep labels readable and align telemetry values and units. Use recurring patterns where they help recognition and vary layout where the task differs.
- **Use imagery that belongs.** Show a trustworthy product view, permitted chart, useful map, or relevant visual. Avoid stock cockpit filler, invented instruments, placeholders posing as real charts, and repeated generic illustrations. Use permitted or clearly labeled synthetic data in demos.
- **Make compact layouts usable.** Preserve accessible contrast, visible focus, meaningful labels, readable type, useful control targets, and navigation by keyboard or assistive technology. Never rely on hue, placement, or an icon alone to communicate an important state. Handle resizing, Dynamic Type where supported, long labels, reduced motion, and system light and dark appearance with overrides. Keep source chart colors intact.

## Required review for changed surfaces

1. **Review the strings.** Inventory new or changed user-facing strings, including accessibility labels, backend error mapping, notifications, and dynamic fallbacks. Remove explanatory prose and check whether the layout and controls still make the next action clear. Keep necessary labels, states, and brief recovery or consequence messages. Inspect for copied spec language, prompts, placeholders, unsupported claims, repeated copy, and decorative headings.
2. **Review the rendered flow.** Open the affected surface with realistic, permitted fixture data. Check the relevant device sizes and appearance modes, plus loading, empty, error or offline states the change can reach. Inspect focus, contrast, clipping, hit targets, and whether status and recovery are clear. For AI-backed or external data flows, verify that malformed results and provider failures lead to authored copy.
3. **Record the evidence.** In the change handoff, name the screens, states, and platforms inspected and the issues fixed. Mark render or device checks pending when the required environment is unavailable. Tools such as Impeccable can flag patterns but cannot judge whether the screen and strings support the pilot’s task.

## Research

- AI design tell catalog and visual heuristics. [Impeccable](https://impeccable.style/slop/) · [Unslop by Damir Sokolovsky, CC BY 4.0](https://heydamir.design/unslop)
- Task-based interface writing, descriptive controls, and error recovery. [GOV.UK](https://www.gov.uk/service-manual/design/writing-for-user-interfaces) · [Nielsen Norman Group](https://www.nngroup.com/articles/ten-usability-heuristics/)
- Accessible names, headings, contrast, focus, and pointer targets. [W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/) · [W3C headings and labels](https://www.w3.org/WAI/WCAG22/Understanding/headings-and-labels.html)
- Protecting prompts and separating model outputs from trusted presentation. [OWASP on system prompt leakage](https://genai.owasp.org/llmrisk/llm072025-system-prompt-leakage/)
