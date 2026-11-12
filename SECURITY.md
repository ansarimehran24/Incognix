# Security notes — Incognix 5.5.0

**This is an unaudited development release. Do not trust it with real confidential enterprise information yet.** Detection is imperfect: any missed personally identifiable value may be sent to the provider as-is.

## Privacy model

- The input lives in an extension-origin iframe. Detected sensitive values are substituted in local extension code; providers receive sanitized content, plus explicitly approved full/partial values if a user grants permission.
- All three providers use a secure extension-origin consent review fetching fields via Chrome extension IPC, not a page-visible text relay. The broker checks the originating tab before accepting the decision.
- Strongly protected identifier families (PAN, bank account, Aadhaar, payment-card, government ID, secret) never provide a disclosure option **once detected**. If a detector misses an identifier, this policy cannot protect it.
- The new hidden preservation guide is **sent to the AI provider** on every Incognix text send. It is hidden in the user's local view, but not cryptographically secret from the provider. This instruction improves the likelihood of verbatim token reuse; it does not guarantee it.
- ChatGPT/Gemini store raw originals for visual restoration in the extension's isolated content-script state and tab-bound extension storage. Local cross-origin iframe text mirrors render originals without assigning them to provider DOM text nodes. Site scripts can still see the original provider-owned **sanitized** text and guide, or remove the overlay.
- Private placeholder maps may remain temporarily in extension session storage to support response restoration; they are not sent to an Incognix cloud server.

## Significant remaining risks

1. **Claude legacy in-page restoration:** The pre-existing Claude implementation replaces tokens in its page DOM with raw values after the provider responds. Provider page scripts may read those values after the replacement. v5.3 changes Claude consent and hides the internal guide, but deliberately leaves that old restoration mechanism in place to preserve its UI. This needs a separate security fix before confidential deployment.
2. **DOM visual mirrors are not tamper-proof:** A host page may rewrite its DOM, display the redacted text, remove or cover an extension iframe, or cause dynamic rich text to appear outside a mirrored area. This can make guides and placeholders visible in unusual layouts.
3. **Attachments:** Images and other files are not scanned for embedded private content. Selecting a file in an enabled composer does not make it safe to send. Browser speech recognition can use an external speech provider.
4. **Detection gaps:** Fast relies on regex/context; Smart uses a value-agnostic risk gate for semantic analysis even with no regex matches, but its heuristics can still miss names/addresses. Deep runs a local model when installed, but generative NER can still miss entities or misclassify them. Failure to initialize is blocked instead of silently downgrading.
5. **Session expiry/reload:** Maps and user-authored message mirrors are session-bound and may not survive browser reloads, extension restarts, or cross-chat navigation. There is no persistent encrypted history.
6. **Model output:** Provider models can paraphrase tokens, ignore the guide, include invented placeholder forms, or use an opaque value for an invalid calculation. Incognix never safely guesses a missing private value from a generic `[Your Name]` label.
7. **Provider UI integration:** Live authenticated ChatGPT, Gemini and Claude websites were not accessible for end-to-end testing during this build. Source/unit tests do not prove the extension cannot leak data due to site DOM changes.

## Production readiness requirements

Move Claude to extension-isolated restoration, add robust privacy-aware attachment handling, evaluate privacy recall/false negatives and consent accuracy across languages, test on live host layouts and Chrome versions, verify both cold/warm inference latency, add security threat modeling and third-party review. Avoid representing this version as enterprise-grade certified DLP.

## v5.4 implementation hardening

Deep requires a genuine, successfully parsed `LanguageModel.prompt` return before protected sending. When Chrome indicates a model download is needed, the service worker does **not** attempt to silently start one without user activation; setup is user-initiated in the dedicated extension page. A last-success timestamp and scan mode (never the prompt) may be saved to extension-local settings. Smart attempts semantic analysis on unlabelled potential names even without structured matches, and blocks when that required check is unavailable. An extracted entity must be a verified substring before masking; no detector is assumed perfect. The diagnostic page uses an intentionally fixed synthetic test sentence, **only for self-testing**—production NER never references that fixture.

## v5.5 minimum-disclosure policy and its limits

`necessity.js` is now the single authority on whether a consent request is justified for Fast, Smart and Deep. The model's recommendation is advisory. A detected value is HIDE by default unless the generalized operation-specific policy finds positive evidence that a placeholder would make the requested operation impossible. A model can veto or reduce certain uncertain requests, but cannot turn an otherwise sufficient placeholder into an option to share. Consent is always explicit and protected categories never have disclosure options.

**Residual risk:** The policy uses finite operation categories, not general reasoning proof. It can miss value-dependent tasks (causing inaccurate third-party answers when tokens are opaque) and can still generate unnecessary consent for unusual phrasings. Prompt injection, missing NER spans, rich provider DOM changes, unscanned files/images and the pre-existing Claude DOM restoration risk are NOT fixed in this release. The model is not bundled; real Chrome LanguageModel execution requires user-device verification.
