# Incognix v5.5.0 — Shared Placeholder Sufficiency & Consent Accuracy

Built directly from v5.4.0. **No changes** to `content-claude.js`, `content-multisite.js`, `composer.js`, `review.js`, inline restoration, image/voice controls, or the web-visible UI. No additional extension permissions.

## Changes

1. Added a **shared, conservative necessity resolver** (`necessity.js`) used by all three modes. A literal mention of a person or field is not a reason to share it; a model verdict cannot override a placeholder-sufficient HIDE decision.
2. Fixed the **letter ambiguity**: drafting a letter is not a request to count/manipulate characters in the recipient's name.
3. Kept legitimate value-dependent operations: exact age/date and salary calculations, character operations on names, coarse geolocation and email-domain operations can still prompt for appropriate consent. Account/PAN/Aadhaar/card/ID/secrets remain non-disclosable.
4. Updated the single-pass LanguageModel extraction/necessity instruction to evaluate each field independently using the placeholder-sufficiency test. The model may reduce *ambiguous* disclosures, but cannot independently unlock new ones.
5. Added adversarial model-verdict, multi-site/mode, document-writing, computation and always-hidden category tests. Example names and complete messages appear **only inside tests**, never as special cases in production decision logic.

## Validation

- 48 Node automated tests passed, including broker tests that simulate a local model incorrectly requesting EXACT for personal names.
- Syntax checks and a synthetic browser-renderer smoke test passed; the ZIP's integrity is checked separately.
- Live authenticated ChatGPT/Gemini/Claude navigation and the real on-device language model were **not** exercised here. This is a development build, not certified enterprise DLP.

## Known limitations

Detection is still imperfect, and any missed entity can pass through unredacted. Conservatively hidden values may prevent the provider from completing some value-dependent tasks. Attachment scanning, Claude's legacy in-page restoration and real-site UI edge cases remain separate open issues; see `SECURITY.md`.

---

# Incognix v5.4.0 — Deep Model Initialization + Smart Semantic Coverage

Built from the supplied v5.3.0 extension. Existing provider-specific composer UI, consent presentation, attachments, voice/dictation, toolbar, and local-restoration behavior are unchanged.

1. Deep now requires actual on-device inference (`LanguageModel.create` + `prompt`) and checks/validates structured output. It blocks on unavailable/uninstalled models, errors, or timeout, reporting actionable errors rather than silently downgrading.
2. Added persistent, user-initiated model setup and real API/inference test (`model-setup.html/js/css`) launched through the toolbar. Initial downloads require browser/user support, which the extension cannot circumvent.
3. Smart now uses `smart-risk.js` to identify when contextual NER may be needed even if regex returns no entities. Ordinary non-personal educational prompts still can use the fast path. Required but unavailable AI blocks protected sending.
4. Simplified the model output schema to `value/type/disclosure`, with consent flags derived in trusted JavaScript. Supports clean warm-session clones where Chrome provides them.
5. Added a last successful model-inference timestamp (mode only, no draft text) to toolbar diagnostics.
6. Retained v5.3 Claude Smart consent, ChatGPT/Gemini display, all three sites' hidden placeholder guidance and restoration flows without editing their respective scripts.

## Validation

- 39 Node regression tests passed; JavaScript syntax and archive checks passed.
- Actual Chrome on-device inference not verified in this environment. User must run the new setup self-test in their installed Chrome. End-to-end authenticated provider interactions remain untested.
- Risk detection is not proof of a complete privacy audit. See `SECURITY.md`.
