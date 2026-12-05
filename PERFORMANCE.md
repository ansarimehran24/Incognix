# Performance and model behavior — Incognix v5.5.0

- **Fast:** No model call. Regex and explicit-context extraction + local consent rules. Limited protection.
- **Smart:** 650ms idle debounce and exact-text/mode cache. A general-purpose risk gate can request a real local AI scan for implicit names even when regex finds none. Obvious educational questions may avoid model inference. If semantic review is required and cannot run, nothing is sent.
- **Deep:** Requires local model readiness and a successful structured `prompt()` response on every uncached draft. No regex-only fallback. Cache avoids a repeat model scan when the exact same draft is submitted.
- **Chrome setup:** A local model download may need direct user activation. This is why model initialization lives in a persistent user-opened extension page. Chrome manages installation and hardware requirements.
- **Inference optimization:** One combined NER/necessity structured-output request with a smaller schema; clean session clones where supported. Model creation and inference can still take multiple seconds.
- **UI:** No changes to existing composer/banner styling, site attachments, microphone, inline restoration or consent dialog from 5.3.

## Measurements

500 iterations of 1,524-character synthetic text (regex + context + merge only): **p50 0.081 ms; p95 0.192 ms; p99 0.271 ms** in this development container. These times **exclude real LanguageModel inference, download, extension messaging, and site delivery.** They are not user-device estimates.

## Verification scope

48 Node tests (including seven new checks for semantic risk routing, mandatory model calls, download-required state, and invalid model output) pass. This environment's headless Chromium was unable to load the extension service worker, so actual `LanguageModel` inference and live ChatGPT/Gemini/Claude integration are **unverified** here. The persistent setup page can test the real local model in the user's Chrome instance. No production performance or security guarantee is asserted.

## v5.5 effect on latency

The shared sufficiency check uses local JavaScript regular expressions and a fixed number of checks per detected field. It does not add a second AI inference stage or any network calls. Model routing remains exactly as in v5.4: Fast bypasses AI, Smart selectively invokes it for semantic detection, and Deep requires model inference. The model instruction is more explicit about minimum disclosure, so actual on-device inference latency may vary. Old benchmark figures above refer to v5.4; run `npm run benchmark` to measure this checkout.
