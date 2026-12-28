const n=document.createElement("style");n.textContent=`:where(:root) { /* zero specificity so <reel> theme values always win */
  /* The default Reel look (from asus-gaming/src/style.css). <reel look="none"> drops this file.
     <reel bg ink dim accent display mono> overrides these values. */
  --bg: #050505;
  --ink: #f2f2f2;
  --dim: #8a8a8a;
  --accent: #e1001a;
  --display: system-ui, sans-serif;
  --mono: ui-monospace, monospace;
  --pad: clamp(20px, 4vw, 56px);
}

* { box-sizing: border-box; margin: 0; padding: 0; }
html { background: var(--bg); }
body {
  background: var(--bg); color: var(--ink);
  font-family: var(--display); font-stretch: 100%;
  -webkit-font-smoothing: antialiased; overflow-x: hidden;
}
a { color: inherit; text-decoration: none; }


/* nav */
.nav {
  position: fixed; inset: 0 0 auto 0; z-index: 10;
  display: flex; align-items: center; justify-content: space-between;
  padding: 22px var(--pad);
  font-family: var(--mono); font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase;
}
.logo { font-family: var(--display); font-weight: 800; font-stretch: 125%; font-size: 15px; letter-spacing: 0.04em; }
.logo span { color: var(--accent); }
.nav nav { display: flex; gap: clamp(14px, 3vw, 36px); }
.nav nav a { color: var(--dim); transition: color .3s; }
.nav nav a:hover, .nav nav a:focus-visible { color: var(--ink); }


.beat-bl { left: var(--pad); bottom: clamp(28px, 7vh, 80px); }
.eyebrow, .kicker {
  font-family: var(--mono); font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--dim);
}
.eyebrow::before { content: ''; display: inline-block; width: 22px; height: 2px; background: var(--accent); vertical-align: middle; margin-right: 12px; }
.hero-title {
  display: flex; gap: 0.12em; line-height: 0.82; margin-top: 14px;
  font-weight: 900; font-stretch: 125%; font-size: clamp(64px, 17vw, 290px); letter-spacing: -0.02em;
}
.line { display: block; overflow: hidden; }
.accent { color: var(--accent); }

.beat-r { right: var(--pad); top: 50%; translate: 0 -50%; max-width: min(440px, 42vw); }
.beat-r .big { margin-top: 12px; font-size: clamp(22px, 2.4vw, 38px); font-weight: 500; font-stretch: 85%; line-height: 1.12; }

.scroll-cue {
  position: absolute; z-index: 3; right: var(--pad); bottom: clamp(28px, 7vh, 80px);
  font-family: var(--mono); font-size: 11px; letter-spacing: 0.2em; text-transform: uppercase; color: var(--dim);
  writing-mode: vertical-rl;
}

/* numbers */
[data-max] { position: relative; min-height: 100vh; min-height: 100svh; display: grid; place-items: center; padding: 96px var(--pad) 56px; z-index: 3; }
.bars-inner { width: min(1100px, 100%); }
.title { margin-top: 14px; max-width: 16ch; font-size: clamp(32px, 5.2vw, 76px); font-weight: 800; font-stretch: 110%; line-height: 0.98; letter-spacing: -0.015em; }
.bars { display: flex; align-items: flex-end; gap: clamp(18px, 5vw, 72px); height: clamp(220px, 40vh, 420px); margin-top: clamp(28px, 5vh, 56px); border-bottom: 1px solid #2a2324; }
.bar { position: relative; flex: 0 0 clamp(90px, 16vw, 220px); height: 100%; display: flex; flex-direction: column; justify-content: flex-end; }
.bar-fill { display: block; width: 100%; height: calc(var(--v, 0) * 100%); background: #3a3233; transform-origin: bottom; }
.bar-now .bar-fill { background: var(--accent); box-shadow: 0 0 60px color-mix(in srgb, var(--accent) 35%, transparent); }
.bar-val { font-family: var(--display); font-stretch: 110%; font-size: clamp(20px, 2.6vw, 36px); font-weight: 700; margin-bottom: 10px; }
.bar-label { position: absolute; top: 100%; margin-top: 10px; font-family: var(--mono); font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--dim); }
.facts { list-style: none; display: flex; flex-wrap: wrap; gap: 14px clamp(24px, 5vw, 64px); margin-top: clamp(48px, 8vh, 80px); font-family: var(--mono); font-size: 13px; color: var(--dim); }
.facts b { display: block; font-family: var(--display); font-stretch: 110%; font-size: clamp(26px, 3vw, 42px); font-weight: 700; color: var(--ink); }

/* end */
.reel-end { position: relative; z-index: 3; min-height: 90vh; display: flex; flex-direction: column; justify-content: center; gap: 28px; padding: 96px var(--pad) 48px; }
.light { font-weight: 900; font-stretch: 125%; font-size: clamp(40px, 9vw, 150px); line-height: 0.9; letter-spacing: -0.02em; }
.light span:last-child { color: var(--accent); }
.end-cta { align-self: flex-start; font-family: var(--mono); font-size: 13px; letter-spacing: 0.08em; text-transform: uppercase; padding: 16px 22px; border: 1px solid var(--accent); transition: background .3s; }
.end-cta:hover, .end-cta:focus-visible { background: var(--accent); }
.fine { max-width: 60ch; font-family: var(--mono); font-size: 11px; line-height: 1.6; color: var(--dim); }

/* phone */
@media (max-width: 760px) {
  .nav nav a:not(:last-child) { display: none; }
  .beat-r { left: var(--pad); right: var(--pad); top: auto; bottom: clamp(28px, 7vh, 80px); translate: none; max-width: none; }
  .scroll-cue { display: none; }
  .bar { flex-basis: 38%; }
}

/* reduced motion: no pins, everything visible */
@media (prefers-reduced-motion: reduce) {
  .beat { position: relative; opacity: 1; inset: auto; translate: none; padding: 24px var(--pad); max-width: none; }
  .seq { height: auto; overflow: visible; }
  .seq-cv { position: relative; height: 70vh; }
  .scroll-cue { display: none; }
  .light span { opacity: 1; }
}
`;document.head.append(n);const e=0;export{e as default};
