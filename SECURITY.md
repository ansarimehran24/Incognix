# Security notes — Incognix 5.5.0

**This is an unaudited development release. Do not trust it with real confidential enterprise information yet.** Detection is imperfect: any missed personally identifiable value may be sent to the provider as-is.

## Privacy model

- The input lives in an extension-origin iframe. Detected sensitive values are substituted in local extension code; providers receive sanitized content, plus explicitly approved full/partial values if a user grants permission.
- All three providers use a secure extension-origin consent review fetching fields via Chrome extension IPC, not a page-visible text relay. The broker checks the originating tab before accepting the decision.
- Strongly protected identifier families (PAN, bank account, Aadhaar, payment-card, government ID, secret) never provide a disclosure option **once detected**. If a detector misses an identifier, this policy cannot protect it.
- The new hidden preservation guide is **sent to the AI provider** on every Incognix text send. It is hidden in the user's local view, but not cryptographically secret from the provider. This instruction improves the likelihood of verbatim token reuse; it does not guarantee it.
- ChatGPT, Gemini, and Claude keep original prompt text and placeholder maps in extension contexts and render restored text in cross-origin extension frames. Claude submission data travels from the composer through extension messaging to its isolated content script; raw text and maps are not sent through the provider page's `window.postMessage` channel. Renderer records use a capability kept out of the iframe URL and are bound by the broker to the browser-assigned renderer frame/document. Provider pages still see sanitized text and the preservation guide, and can remove or obscure the visual mirror.
- Private placeholder maps may remain temporarily in extension session storage to support response restoration; they are not sent to an Incognix cloud server.

## Significant remaining risks

1. **Renderer isolation still needs real-browser verification:** Claude, ChatGPT, and Gemini now render restored text in extension-origin frames and the broker checks a private capability plus browser frame/document identity. The regression tests use mocked senders and synthetic frames; they do not prove the boundary against a live provider page or every Chrome lifecycle case. Provider DOM changes can still remove, cover, or misalign mirrors.
2. **DOM visual mirrors are not tamper-proof:** A host page may rewrite its DOM, display the redacted text, remove or cover an extension iframe, or cause dynamic rich text to appear outside a mirrored area. This can make guides and placeholders visible in unusual layouts.
3. **Attachments:** Images and other files are not scanned for embedded private content. Selecting a file in an enabled composer does not make it safe to send. Browser speech recognition can use an external speech provider.
4. **Detection gaps:** Fast relies on regex/context; Smart uses a value-agnostic risk gate for semantic analysis even with no regex matches, but its heuristics can still miss names/addresses. Deep runs a local model when installed, but generative NER can still miss entities or misclassify them. Failure to initialize is blocked instead of silently downgrading.
5. **Session expiry/reload:** Maps and user-authored message mirrors are session-bound and may not survive browser reloads, extension restarts, or cross-chat navigation. Private prompt and display data may remain in `chrome.storage.session` until removed or the browser session ends; the three-hour display TTL blocks reads but does not guarantee immediate deletion of expired display records. There is no persistent encrypted history.
6. **Model output:** Provider models can paraphrase tokens, ignore the guide, include invented placeholder forms, or use an opaque value for an invalid calculation. Incognix never safely guesses a missing private value from a generic `[Your Name]` label.
7. **Provider UI integration:** Live authenticated ChatGPT, Gemini and Claude websites were not accessible for end-to-end testing during this build. Source/unit tests do not prove the extension cannot leak data due to site DOM changes.

## Production readiness requirements

Move Claude to extension-isolated restoration, add robust privacy-aware attachment handling, evaluate privacy recall/false negatives and consent accuracy across languages, test on live host layouts and Chrome versions, verify both cold/warm inference latency, add security threat modeling and third-party review. Avoid representing this version as enterprise-grade certified DLP.

## v5.4 implementation hardening

Deep requires a genuine, successfully parsed `LanguageModel.prompt` return before protected sending. When Chrome indicates a model download is needed, the service worker does **not** attempt to silently start one without user activation; setup is user-initiated in the dedicated extension page. A last-success timestamp and scan mode (never the prompt) may be saved to extension-local settings. Smart attempts semantic analysis on unlabelled potential names even without structured matches, and blocks when that required check is unavailable. An extracted entity must be a verified substring before masking; no detector is assumed perfect. The diagnostic page uses an intentionally fixed synthetic test sentence, **only for self-testing**—production NER never references that fixture.

## v5.5 minimum-disclosure policy and its limits

`necessity.js` is now the single authority on whether a consent request is justified for Fast, Smart and Deep. The model's recommendation is advisory. A detected value is HIDE by default unless the generalized operation-specific policy finds positive evidence that a placeholder would make the requested operation impossible. A model can veto or reduce certain uncertain requests, but cannot turn an otherwise sufficient placeholder into an option to share. Consent is always explicit and protected categories never have disclosure options.

**Residual risk:** The policy uses finite operation categories, not general reasoning proof. It can miss value-dependent tasks (causing inaccurate third-party answers when tokens are opaque) and can still generate unnecessary consent for unusual phrasings. Prompt injection, missing NER spans, rich provider DOM changes, unscanned files/images, and live-provider behavior are NOT fully resolved by this release. The renderer authorization tests are synthetic and do not replace a real Chrome security review. The model is not bundled; real Chrome LanguageModel execution requires user-device verification.
