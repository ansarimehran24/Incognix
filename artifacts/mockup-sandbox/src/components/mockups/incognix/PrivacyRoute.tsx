import { useState } from "react";
import "./privacyroute.css";

const chapters = [
  {
    eyebrow: "01 / THE DRAFT",
    title: "You write the whole thought.",
    body: "Start with the context that makes an answer useful. In this example, the name is fictional and the text never leaves this page.",
    tag: "YOUR BROWSER",
  },
  {
    eyebrow: "02 / THE LOCAL CHECK",
    title: "A quiet review happens first.",
    body: "Incognix checks for detectable details in your browser. Depending on your mode, it may use rules and Chrome’s on-device model.",
    tag: "ON YOUR DEVICE",
  },
  {
    eyebrow: "03 / YOUR CHOICE",
    title: "You decide what travels.",
    body: "Detected details can become opaque tokens. If a task truly needs one, a consent review lets you choose what to share.",
    tag: "EXPLICIT CONSENT",
  },
];

const modes = [
  {
    name: "Fast",
    kicker: "RULES ONLY",
    detail: "Quick rules-based review. Limited coverage, especially for details without clear patterns.",
    coverage: "Narrower review",
  },
  {
    name: "Smart",
    kicker: "SELECTIVE LOCAL AI",
    detail: "Rules first; local model checks only when a semantic risk gate asks for one. No cloud fallback.",
    coverage: "Selective inference",
  },
  {
    name: "Deep",
    kicker: "LOCAL MODEL REQUIRED",
    detail: "Requires a successful local model check for each uncached draft. Still not comprehensive.",
    coverage: "Broader, fallible",
  },
];

export default function PrivacyRoute() {
  const [chapter, setChapter] = useState(0);
  const [mode, setMode] = useState(1);
  const [showToken, setShowToken] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const active = chapters[chapter];

  return (
    <main className="pr-page">
      <header className="pr-header">
        <a className="pr-brand" href="#top" aria-label="Incognix home">
          <span className="pr-mark"><i /><i /><i /></span>
          <span>incognix<span className="pr-period">.</span></span>
        </a>
        <button
          className="pr-menu-toggle"
          type="button"
          aria-expanded={mobileMenuOpen}
          aria-label={mobileMenuOpen ? "Close navigation" : "Open navigation"}
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
        >
          <span /><span />
        </button>
        <nav className={mobileMenuOpen ? "pr-nav pr-nav-open" : "pr-nav"} aria-label="Main navigation">
          <a href="#how-it-works" onClick={() => setMobileMenuOpen(false)}>How it works</a>
          <a href="#tradeoffs" onClick={() => setMobileMenuOpen(false)}>Review modes</a>
          <a href="#limits" onClick={() => setMobileMenuOpen(false)}>Know the limits</a>
          <a className="pr-nav-cta" href="#installation" onClick={() => setMobileMenuOpen(false)}>Install guide <span>↗</span></a>
        </nav>
      </header>

      <section className="pr-opening" id="top">
        <div className="pr-opening-copy">
          <p className="pr-overline"><span className="pr-live-dot" /> A SMALL PAUSE, BUILT INTO YOUR FLOW</p>
          <h1>Before your words<br />become <em>someone else’s data.</em></h1>
          <p className="pr-lede">
            Incognix gives you a local review and a clear choice before a prompt reaches ChatGPT, Gemini, or Claude. The provider still receives your prompt. The difference is a moment to look.
          </p>
          <div className="pr-opening-actions">
            <a className="pr-button" href="#how-it-works">Walk through a prompt <span>↓</span></a>
            <a className="pr-underlink" href="#limits">Read the limits first</a>
          </div>
          <div className="pr-caveat"><b>!</b><span>Development build, not security-audited. Explore with fictional details only.</span></div>
        </div>
        <aside className="pr-side-note" aria-label="A note about protection">
          <span className="pr-side-index">A NOTE ON “PRIVATE”</span>
          <p>Local-first is not the same as private-from-your-provider.</p>
          <span className="pr-side-rule" />
          <small>Your selected AI still receives the protected prompt.</small>
        </aside>
        <div className="pr-opening-foot"><span>01 — THE MOMENT BEFORE SEND</span><span>SCROLL TO FOLLOW THE PROMPT <b>⌄</b></span></div>
      </section>

      <section className="pr-journey" id="how-it-works">
        <div className="pr-journey-head">
          <div>
            <p className="pr-overline">A PROMPT, SEEN FROM THREE SIDES</p>
            <h2>Follow the <em>handoff.</em></h2>
          </div>
          <p className="pr-journey-intro">Not a shield around the whole conversation. A deliberate checkpoint before it leaves your browser.</p>
        </div>
        <div className="pr-journey-layout">
          <div className="pr-chapter-list" role="tablist" aria-label="Prompt journey">
            {chapters.map((item, index) => (
              <button
                className={chapter === index ? "pr-chapter pr-chapter-active" : "pr-chapter"}
                key={item.eyebrow}
                type="button"
                role="tab"
                aria-selected={chapter === index}
                onClick={() => setChapter(index)}
              >
                <span className="pr-chapter-num">0{index + 1}</span>
                <span>{item.eyebrow.split("/ ")[1]}</span>
                <span className="pr-chapter-arrow">↗</span>
              </button>
            ))}
            <div className="pr-chapter-foot">SELECT A STEP TO FOLLOW THE TEXT</div>
          </div>

          <article className="pr-stage" role="tabpanel">
            <div className="pr-stage-top">
              <span>{active.eyebrow}</span>
              <span className="pr-stage-state"><i /> {active.tag}</span>
            </div>
            <h3>{active.title}</h3>
            <p className="pr-stage-description">{active.body}</p>
            <div className="pr-sample">
              <div className="pr-sample-meta"><span>FICTIONAL SAMPLE</span><span>DRAFT / PERSONAL INTRO</span></div>
              <p>
                Hi, I’m <span className={showToken ? "pr-redacted pr-redacted-on" : "pr-redacted"}>{showToken ? "[PRIVATE_PERSON_1]" : "Mira Shah"}</span>. Help me write a thoughtful note to my new team.
              </p>
              <div className="pr-sample-bottom">
                <span>{showToken ? "A detected value is represented by a token." : "Names may be missed. Detection is imperfect."}</span>
                <button type="button" onClick={() => setShowToken(!showToken)}>
                  {showToken ? "Show original" : "See token"} <span>↗</span>
                </button>
              </div>
            </div>
            <div className="pr-stage-foot">
              <span><i className="pr-shield-mark">◇</i> TEXT REVIEWED IN YOUR BROWSER</span>
              <span>EXAMPLE ONLY — NOTHING SENT</span>
            </div>
          </article>

          <aside className="pr-journey-aside">
            <span className="pr-aside-label">THE BOUNDARY</span>
            <div className="pr-boundary-line"><i /><span>YOUR DEVICE</span><b>→</b><span>AI PROVIDER</span></div>
            <p>Protected text still travels to the provider you choose. Approved values may be included. Attachments are not scanned.</p>
            <a href="#limits">See what can be missed <span>↗</span></a>
          </aside>
        </div>
      </section>

      <section className="pr-mode-section" id="tradeoffs">
        <div className="pr-mode-inner">
          <div className="pr-mode-intro">
            <p className="pr-overline">PICK THE REVIEW THAT FITS</p>
            <h2>Three modes.<br /><em>No magic setting.</em></h2>
            <p>Different checks make different trade-offs. Try a mode to see what it asks of your device.</p>
            <div className="pr-mode-warning"><span>!</span><p>Smart and Deep rely on Chrome’s on-device model. Setup is user-initiated; no cloud model is used as a fallback.</p></div>
          </div>
          <div className="pr-mode-console">
            <div className="pr-console-tabs" role="tablist" aria-label="Protection mode">
              {modes.map((item, index) => (
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === index}
                  className={mode === index ? "pr-mode-tab pr-mode-tab-active" : "pr-mode-tab"}
                  onClick={() => setMode(index)}
                  key={item.name}
                >
                  <span>0{index + 1}</span>{item.name}
                </button>
              ))}
            </div>
            <div className="pr-mode-detail" role="tabpanel">
              <div className="pr-mode-detail-top"><span>{modes[mode].kicker}</span><span>REVIEW PROFILE 0{mode + 1}</span></div>
              <h3>{modes[mode].name}</h3>
              <p>{modes[mode].detail}</p>
              <div className="pr-meter-row">
                <span>REVIEW SCOPE</span>
                <div className="pr-meter" aria-label={modes[mode].coverage}>
                  {[0, 1, 2, 3, 4].map((tick) => <i key={tick} className={tick <= (mode === 0 ? 1 : mode === 1 ? 2 : 4) ? "pr-meter-lit" : ""} />)}
                </div>
                <b>{modes[mode].coverage}</b>
              </div>
              <div className="pr-mode-disclaimer">A broader review can still miss sensitive details. No mode is comprehensive.</div>
            </div>
          </div>
        </div>
      </section>

      <section className="pr-limits" id="limits">
        <div className="pr-limits-head">
          <p className="pr-overline">READ THIS BEFORE INSTALLING</p>
          <h2>Good boundaries<br />include <em>the gaps.</em></h2>
          <p>Incognix is a development build. It is not enterprise DLP, and it is not a promise that sensitive information cannot get through.</p>
        </div>
        <div className="pr-limit-ledger">
          <article><span className="pr-limit-code">A / 01</span><div><h3>Detection can miss things</h3><p>Names, context, and details without clear patterns can pass through unchanged.</p></div><span className="pr-limit-mark">↗</span></article>
          <article><span className="pr-limit-code">A / 02</span><div><h3>Files are outside the scan</h3><p>Images and other attachments are not checked for private content.</p></div><span className="pr-limit-mark">↗</span></article>
          <article><span className="pr-limit-code">A / 03</span><div><h3>The provider remains in the loop</h3><p>Your resulting prompt goes to the AI provider, including any values you approve.</p></div><span className="pr-limit-mark">↗</span></article>
          <article><span className="pr-limit-code">A / 04</span><div><h3>Restoration has boundaries</h3><p>Exact tokens may be restored in your view. Paraphrased or ignored tokens cannot be reliably restored.</p></div><span className="pr-limit-mark">↗</span></article>
        </div>
      </section>

      <section className="pr-install" id="installation">
        <div className="pr-install-top"><span>READY TO EXPLORE?</span><span>CHROME EXTENSION · UNPACKED BUILD</span></div>
        <div className="pr-install-body">
          <div><p className="pr-overline">START WITH A FICTIONAL PROMPT</p><h2>Try the pause<br />before <em>send.</em></h2></div>
          <div className="pr-install-copy"><p>Install the development build, review what it does, and keep made-up details in your first tests. Incognix has no separate prompt server in this flow.</p><a className="pr-button" href="#install-steps">Read the install guide <span>↓</span></a></div>
        </div>
        <div className="pr-install-steps" id="install-steps">
          <span><b>01</b> Download the extension package</span>
          <span><b>02</b> Load it in Chrome’s extensions page</span>
          <span><b>03</b> Configure with sample data only</span>
        </div>
      </section>

      <footer className="pr-footer">
        <a className="pr-brand" href="#top"><span className="pr-mark"><i /><i /><i /></span><span>incognix<span className="pr-period">.</span></span></a>
        <span>A considered checkpoint between your words and AI.</span>
        <span className="pr-footer-note">DEVELOPMENT BUILD · NOT AUDITED · NOT A GUARANTEE OF PRIVACY</span>
      </footer>
    </main>
  );
}
