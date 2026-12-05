# Incognix v5.5.0 — Minimum-Disclosure Consent Engine

A local-first Chrome Manifest V3 extension for **ChatGPT, Gemini and Claude**. Protects detected sensitive values using random placeholder tokens before submitting a prompt. No separate Python service, cloud detector, Ollama, or backend setup is required. **Development build, not security-audited enterprise DLP. Use fictional test data first.**

## New in v5.5 (on top of v5.4)

- **One necessity policy across Fast, Smart and Deep.** All three modes now apply the same *placeholder-sufficiency test*, one detected entity at a time. When a task can be performed using an opaque placeholder and local restoration, the field is **HIDE** and no permission dialog is shown.
- **No false exact-consent request for writing a letter.** The generic rules no longer mistake the noun *letter* (a written document) for an instruction to manipulate the characters of a person's name. Letter-writing, summaries, greetings and ordinary narratives generally preserve names as placeholders.
- **Model output is advisory, not permission authority.** A Deep/Smart LanguageModel recommendation of EXACT/PARTIAL cannot independently turn a rule-based HIDE into a consent popup. In ambiguous value-dependent operations, the model can instead recommend *less* sharing. Direct computations and explicit spelling/character operations retain their necessary consent checks.
- **Updated on-device classification instruction.** It now requires an explicit placeholder-sufficiency thought experiment before suggesting any disclosure, distinguishing *referring to* a value from *operating on* it. No person's name or complete request is encoded in production necessity logic.
- **Previously locked categories remain locked**, including bank account, PAN, Aadhaar, payment-card, ID and secrets. No new site permissions, backend, network calls or model downloads were added by this update.
- **Provider-specific controls retained:** Composer, consent dialog, images, dictation and in-conversation restoration remain part of the product. The current build includes message-boundary and renderer changes; these files are not unchanged from earlier builds.

## Preserved from v5.4 (on top of v5.3)

- **Deep mode actually requires an on-device `LanguageModel.prompt()` call.** It can no longer report success after a missing model, unfinished download, failed inference, invalid JSON output, or timeout. The extension refuses protected Send and shows a specific error. This is not the same as a guarantee that NER catches every name.
- **First-time model setup:** Chrome may require a user gesture to download its local model. Click the extension toolbar icon → **Initialize & test local AI** → **Initialize & run test**. The persistent extension tab triggers Chrome model creation and a real structured-output inference with *fictional test text only*. Check that inference succeeds before selecting Deep. A device may be incompatible regardless of these changes.
- **Smart mode can scan unlabelled names.** A conservative general-purpose semantic risk gate now requests local inference even when regex/context detects no sensitive values, including ordinary narrative sentences containing potential names. If the required model scan is unavailable, Smart refuses to send rather than silently downgrading to rules. It still skips the model for some clearly general informational requests or fully detected explicit fields.
- **Less work per AI inference:** A small structured-output schema replaces the older many-boolean schema. When supported by Chrome, the engine clones the warm model session to avoid cross-request history contamination. The existing 650ms draft debounce and exact-draft cache remain intact.
- **Operational visibility:** Settings show Chrome's model availability and the timestamp/mode of the most recent successful extension-owned semantic scan. No raw prompt text is written to diagnostic storage.
- **Current implementation:** Later hardening changed provider integration, placeholder detection and response displays. The historical v5.4 behavior above does not mean the current site-integration files are unchanged from v5.3.

## Features retained from v5.3

- **Unified consent on Claude:** A recognized value needed to calculate/compare/check something (for example, a DOB required for exact-age computation) can now trigger **Don't share / Share partially / Share fully** on Claude as well as ChatGPT/Gemini. A secure extension-owned dialog handles these decisions. Highly protected identifiers remain non-disclosable even if the task asks for them.
- **Local prompt display:** Incognix sends placeholders and a provider-visible formatting guide, then attempts to show the authored prompt in an extension-origin frame aligned with the matching chat message. ChatGPT, Gemini and Claude use this extension-origin display architecture. Originals and placeholder maps also exist in extension-isolated content-script memory and broker/session records; they are not written into provider DOM by the text-restoration path.
- **Assistant restoration:** When a model reuses recognized `[PRIVATE_...]` tokens, Incognix locally displays their original values in the response. It does not invent values when the model paraphrases or ignores a token.
- **Preservation instructions on protected text sends:** ChatGPT, Gemini and Claude receive a short append-only instruction asking the model to preserve placeholders as literal nouns/values, rather than replying with generic `[Your Name]` style labels. A functioning local mirror omits this instruction from the displayed user message; the provider still receives it. Neither mirror operation nor provider compliance is guaranteed.
- **Existing UI retained:** No separate restored-response popup. Site-specific composer controls, attachments, dictation and toggle behavior are not intentionally redesigned.

## Installation

Download the [Incognix v5.5.0 developer package](website/downloads/Incognix-v5.5.0.zip) (also linked from the [installation guide](website/install.html)). It contains the extension files only, not the marketing website. This is an unaudited developer build, not a Chrome Web Store release.

The website provides a free manual developer download, not a one-click store installation. The Chrome Web Store listing is unpublished; no listing URL or extension ID is available to share. Use desktop Chrome 138 or newer.

1. Extract `Incognix-v5.5.0.zip` (do **not** load the `.zip` directly in Chrome).
2. Open `chrome://extensions` and enable **Developer mode**.
3. **Disable or remove older Incognix versions** to avoid duplicated overlays.
4. Select **Load unpacked**, then choose the extracted folder that directly contains `manifest.json`. Its name depends on how your extraction tool names the destination; do not select a parent folder or the ZIP.
5. Refresh your tabs at `chatgpt.com`, `gemini.google.com` and `claude.ai`.
6. Click the extension toolbar icon and choose **Initialize & test local AI**. In the newly opened tab click **Initialize & run test**. Wait for the actual local inference result.
7. If installed/verified, select **Deep** mode and test a fictional unlabelled-person prompt first. **Smart** mode can be used for lower latency with conservative semantic triage. Do not use Fast for confidential material.

**Updates are manual.** Download a newer developer package when one is provided, extract it, then replace the contents of the loaded folder and click **Reload** for Incognix in `chrome://extensions`, or remove the old copy and load the new folder. Refresh provider tabs afterward. This download route has no Chrome Web Store automatic-update delivery.

### Maintainer package commands

After changing the extension, run `npm run extension:package` to create `website/downloads/Incognix-v<manifest-version>.zip`. It reads the version from `manifest.json` and packages only the extension runtime files. Run `npm run extension:check` to verify the archive matches the current runtime files and that README/website download links use the same version. Run `npm run test:package` to test stale-link detection.

## How sharing and restoration work

Given the fictional input:

`My name is Mira Shah. My PAN is ABCDE1234F. Write a polite bank email.`

The AI receives a message containing random tokens (for example `[PRIVATE_PERSON_1_A1B2C3]` and `[PRIVATE_PAN_1_D4E5F6]`) plus the internal formatting guide. **You should see your original message** in the conversation. If the response repeats a real generated token exactly, Incognix replaces it only in your local display.

For `My DOB is 10/04/2005. Calculate my exact age.` the consent dialog may appear. **Don't share** leaves an opaque placeholder (so the model cannot correctly calculate the exact age); **Share partially** can reveal the birth year; **Share fully** gives the actual date to the provider. None of these decisions is automatic. When a PAN or account number is detected, it remains locked to Don't share.

## When consent appears

Incognix now treats a person's name in a written document or ordinary account of events as **placeholder-sufficient**. A model's assertion that the name is needed cannot, on its own, prompt the user to disclose it. When a request explicitly requires the literal characters of a name (such as spelling analysis) or a numerical/date calculation, the relevant value can still require consent. Some coarse location, date, domain or financial operations may instead offer a partial disclosure.

Rules are category/operation based, not hardcoded for specific people, example prompts or organizations. This reduces unnecessary popups but does **not** constitute perfect natural-language understanding: new operation types may be conservatively hidden even when sharing would help, and undetected sensitive values remain a privacy risk. The policy is evaluated independently for each field; one necessary DOB does not unlock an unrelated name or PAN.

## Protection modes

| Mode | Behavior |
| --- | --- |
| Fast | Regex + general explicit-context detection and rule-based necessity consent; no LanguageModel wait; limited coverage. |
| Smart (default) | Fast scan for clear requests; mandatory on-device semantic inference when general text may contain an unlabelled personal entity, even with zero regex hits. Blocks when the model is needed but unavailable. |
| Deep | Requires a real successful local model inference with structured results for each uncached draft. If required inference is unavailable or fails, protected sending is blocked with setup guidance. |

**Smart does not call LanguageModel on every prompt.** It runs on potentially implicit-person prompts even when no deterministic detector matched; this gating is probabilistic and can still miss subtle personal details. Deep is broader but is **not** comprehensive and can still miss names. All modes should be independently validated on fictional data.

## Test commands (developer only)

Requires Node.js; **end users do not need Node.js**.

```bash
npm test
npm run syntax
npm run test:package
npm run benchmark
python tests/inline-smoke.py
```

The automated tests use mock LanguageModel responses to verify method invocation and safe error handling. They are **not** a real Gemini Nano benchmark. The broker tests cover renderer capability/frame authorization, and the Claude composer test captures provider-facing messages to ensure they contain no original text or placeholder map. The renderer smoke test uses synthetic cross-origin frames. These tests do not verify Chrome's real extension-frame sender identity or authenticated provider websites. ChatGPT/Gemini inline positioning, Claude restoration, and the actual Chrome model **still require real-device browser checks**.

## Temporary data and settings

Draft analysis is cached in extension memory for reuse on an identical draft, with a 90-second reuse limit. Original prompts, detected entities, sanitized prompts and placeholder maps are held in broker memory and may be saved in `chrome.storage.session`; restored display trees and renderer capabilities may also be saved there. Originals/maps are also held in the isolated content script while the page is active. Chrome's local model may hold working context in memory.

Prompt-session access expires three hours after creation; display-record access expires three hours after its latest update. These are access/expiry checks, not guaranteed deletion timers. Cleanup happens on particular operations, and expired display records may remain in session storage until removed or the browser session ends. This is not persistent encrypted history, and reloads/restarts/navigation may lose the context needed for restoration.

`chrome.storage.local` stores the selected scan mode, provider enable/disable preferences, and the timestamp/mode of the most recent successful semantic inference. That diagnostic record does not contain the prompt. Local processing does not stop the selected AI provider from receiving and handling the submitted prompt under its own policies.

## Known limitations

- The provider's own native chat DOM continues to contain sanitized messages and the internal guide; the extension hides that content **visually** where its mirror is functioning. If a page reloads, layout changes, or the extension is disabled, you may see the provider-native placeholders/guide again. Copying text with native site controls can copy that underlying content.
- Claude's original prompt and placeholder map are relayed through extension messaging, not the provider page's `window.postMessage` channel. Restored text is rendered in extension-origin frames. A renderer URL contains a record ID, not its separate capability. The broker requires the correct capability and tab, binds the first authorized read to a browser-assigned frame ID, and tracks the document ID; a new document in that same frame can re-authenticate with the capability. A different frame is rejected after binding. This is not a guarantee against every frame-lifecycle attack, and synthetic tests do not replace real Chrome security verification or an independent audit.
- Not all page-facing messaging is confidential or fully authenticated. Composer control/status, draft-state and slash-query messages use `window.postMessage`, some with `'*'` as the target. Composer input checks the parent window and a page-visible nonce rather than a private capability. Provider-page scripts can observe page-facing data and influence controls; renderer authorization does not cover this whole surface.
- File and image content is not privacy-scanned. In particular, images pasted/dropped into the Claude composer are forwarded as File objects through the parent-window message channel before Send; provider-page scripts may observe them. Do not assume attachments remain private until Send. Audio recognition may use browser-managed external processing. Avoid sensitive attachments and dictation.
- Models may not repeat tokens exactly. A hidden guide cannot guarantee their behavior, and opaque placeholders cannot support exact numeric computation unless the necessary value was approved for sharing.
- Site changes can break send confirmation, attachment handling, or visual alignment. No Chrome Web Store/enterprise audit has been performed.

See `SECURITY.md`, `PERFORMANCE.md` and `CHANGELOG.md`.

## Deep mode troubleshooting

- **Unavailable:** the Chrome Prompt API or on-device model isn't supported by this browser/profile/device. Check your Chrome version, platform, disk space and memory; see `chrome://on-device-internals`. An extension cannot force-enable Gemini Nano on unsupported hardware.
- **Download required:** run **Initialize & test local AI** from the toolbar (not from the service worker). The model may download once on first use. Keep the setup tab open while it initializes.
- **Inference/JSON failed or timed out:** the private prompt is not sent. Re-run the setup diagnostic, check Chrome model internals and try a short fictional prompt.
- **Model works but missed a name:** local language models are probabilistic. The setup page reports a synthetic-name test separately from basic inference success. Real confidential use is not recommended without recall/security evaluation.

The model is **not bundled in the ZIP**; Chrome manages its model installation. No cloud fallback is introduced. Detection/scanning is geared toward English. Never treat this unaudited extension as certified enterprise DLP.
