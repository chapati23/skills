// Annotated critique page: the engine. Local addition (docs/third-party-skills.md).
// critique-annotate.mjs embeds this file and one critique's data into a copy of
// the reviewed page. The data script calls window.__impeccableAnnotate(data),
// or (helpers) => data. Nothing here knows about any one page.
(() => {
  if (window.__impeccableAnnotate) return;
  const PANEL_W = 392, DOCK_AT = 1560, RETRIES = 45, HOLD_MS = 2400;
  const HEADER_MAX = 0.4; // a detected header is at most this share of the window's height
  const PAD = 6; // air between a target and its outline or ripple, so the line never touches the content
  const SEVS = ["P0", "P1", "P2", "P3", "Minor"];
  const SEV_NAME = { P0: "Blocking", P1: "Major", P2: "Minor", P3: "Polish" }; // critique.md "Issue Severity"

  const q = (s, r = document) => (r ? [...r.querySelectorAll(s)] : []);
  // visible: a box with size, not hidden by visibility, display or content-visibility (offscreen still counts)
  const vis = (e) => {
    if (!e || !e.getBoundingClientRect) return false;
    const r = e.getBoundingClientRect(); if (!(r.height > 0 && r.width > 0)) return false;
    return e.checkVisibility ? e.checkVisibility({ visibilityProperty: true }) : getComputedStyle(e).visibility !== "hidden";
  };
  const inUi = (e) => !!(e.closest && e.closest(".cq-ui"));
  const over = (e) => e.scrollWidth > e.clientWidth + 1;
  // a header is a fixed or sticky bar at the top, at least half the window wide. A taller box is an
  // app shell or an overlay root, not a bar: treated as a header, it hid every circle in view.
  const isHeaderBox = (position, top, r, w, h) => (position === "fixed" || position === "sticky") && top <= 1 && r.width >= w / 2 && r.height <= h * HEADER_MAX;
  const txt = (e) => (e.textContent || "").trim();
  const hit = (re, s) => { re.lastIndex = 0; return re.test(s); }; // a /g or /y regex must not alternate between calls

  // Finders for critique authors. Each returns a function that finds the element
  // when the engine asks; a plain () => Element works in the same places.
  const helpers = {
    // first visible match; { text: /re/ } tests its trimmed text, { overflow: true } needs scrollWidth > clientWidth
    sel: (css, o = {}) => () => q(css).find((e) => !inUi(e) && vis(e) && (!o.text || hit(o.text, txt(e))) && (!o.overflow || over(e))) || null,
    // first visible leaf element (no element children) whose trimmed text matches; { within: css } narrows the search
    text: (re, o = {}) => () => q("*", o.within ? document.querySelector(o.within) : document.body)
      .find((e) => e.tagName !== "SCRIPT" && e.tagName !== "STYLE" && !inUi(e) && e.children.length === 0 && vis(e) && hit(re, txt(e))) || null,
    // first visible element whose aria-label matches
    aria: (re) => () => q("[aria-label]").find((e) => !inUi(e) && vis(e) && hit(re, e.getAttribute("aria-label"))) || null,
    // first visible element (matching css, if given) whose content is wider than its box
    overflowing: (css = "body *") => () => q(css).find((e) => !inUi(e) && vis(e) && over(e)) || null,
  };

  const css = `
  .cq-ui { --cq-ink:#1d1b26; --cq-sub:#5d5a6b; --cq-bg:#ffffff; --cq-line:#e4e1ec; --cq-p0:#b42318; --cq-acc:#c2185b; --cq-p2:#7b4fd6; --cq-min:#6b7280; --cq-soft:#faf8fd; --cq-on:#ffffff; --cq-edge:#ffffff;
    font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--cq-ink); }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) .cq-ui { --cq-ink:#ecebf2; --cq-sub:#aaa7b8; --cq-bg:#1c1b22; --cq-line:#34323e; --cq-p0:#ff7a70; --cq-acc:#f06292; --cq-p2:#a888f0; --cq-min:#9aa1ad; --cq-soft:#24232c; --cq-on:#17161c; --cq-edge:#17161c; } }
  :root[data-theme="dark"] .cq-ui { --cq-ink:#ecebf2; --cq-sub:#aaa7b8; --cq-bg:#1c1b22; --cq-line:#34323e; --cq-p0:#ff7a70; --cq-acc:#f06292; --cq-p2:#a888f0; --cq-min:#9aa1ad; --cq-soft:#24232c; --cq-on:#17161c; --cq-edge:#17161c; }
  html.cq-open.cq-dock { margin-right: ${PANEL_W}px; }
  #cq-panel { position: fixed; top: 0; right: 0; bottom: 0; width: ${PANEL_W}px; z-index: 2147483000; background: var(--cq-bg);
    border-left: 1px solid var(--cq-line); box-shadow: -8px 0 24px rgba(20,16,40,.08); display: flex; flex-direction: column; }
  html:not(.cq-open) #cq-panel { transform: translateX(100%); visibility: hidden; }
  #cq-panel header { padding: 18px 20px 14px; border-bottom: 1px solid var(--cq-line); }
  #cq-panel h1 { font-size: 17px; margin: 0; font-weight: 650; letter-spacing: -.01em; text-wrap: balance; }
  #cq-panel .k { font-size: 12px; color: var(--cq-sub); margin: 2px 0 10px; }
  #cq-panel .score { display: flex; align-items: baseline; gap: 10px; }
  #cq-panel .score b { font-size: 26px; font-weight: 700; font-variant-numeric: tabular-nums; }
  #cq-panel .score .was-note { color: var(--cq-sub); font-size: 13px; }
  #cq-panel .meter { height: 6px; border-radius: 3px; background: var(--cq-line); margin: 8px 0 4px; position: relative; overflow: hidden; }
  #cq-panel .meter i { position: absolute; inset: 0 auto 0 0; border-radius: 3px; }
  #cq-panel .meter .was { width: 3px; background: var(--cq-ink); opacity: .75; z-index: 1; }
  #cq-panel .meter .now { background: var(--cq-acc); opacity: .85; }
  #cq-panel .legend { color: var(--cq-sub); font-size: 12px; font-variant-numeric: tabular-nums; }
  #cq-panel .tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 12px; }
  #cq-panel button { white-space: nowrap; font: inherit; font-size: 12px; border: 1px solid var(--cq-line); background: var(--cq-soft); color: var(--cq-ink); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
  #cq-panel button:hover { border-color: var(--cq-sub); }
  #cq-panel button:active, .cq-chip:active { background: var(--cq-line); }
  #cq-panel button:focus-visible, #cq-open button:focus-visible { outline: 2px solid var(--cq-ink); outline-offset: 2px; }
  #cq-list { overflow: auto; padding: 6px 12px 24px; scrollbar-width: thin; scrollbar-color: var(--cq-line) transparent; }
  .cq-group { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: var(--cq-sub); font-weight: 600; margin: 14px 8px 0; }
  .cq-issue { padding: 12px 8px 14px; border-bottom: 1px solid var(--cq-line); }
  .cq-issue h2 { display: flex; align-items: center; gap: 8px; font-size: 14px; margin: 0 0 6px; font-weight: 650; }
  .cq-tag { font-size: 11px; font-weight: 700; padding: 1px 6px; border-radius: 4px; color: var(--cq-on); background: var(--cq-acc); }
  .cq-tag.P0 { background: var(--cq-p0); } .cq-tag.P2 { background: var(--cq-p2); } .cq-tag.P3, .cq-tag.Minor { background: var(--cq-min); }
  .cq-issue p { margin: 0 0 6px; color: var(--cq-sub); }
  .cq-issue p.fix { color: var(--cq-ink); } .cq-issue p.fix::before { content: "Fix · "; font-weight: 600; }
  .cq-issue code { font-size: 12px; }
  .cq-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .cq-chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px 3px 3px; border-radius: 999px; border: 1px solid var(--cq-line); background: var(--cq-soft); cursor: pointer; font-size: 12px; color: var(--cq-ink); }
  .cq-chip:hover, .cq-chip:focus-visible { border-color: var(--cq-sub); outline: none; }
  .cq-chip:focus-visible { box-shadow: 0 0 0 2px var(--cq-ink); }
  .cq-chip.cq-miss { border-style: dashed; }
  .cq-chip .cq-dot { position: static; transform: none; width: 20px; height: 20px; font-size: 10px; box-shadow: none; }
  .cq-chip small { color: var(--cq-sub); font-size: 12px; }
  #cq-pins { position: absolute; top: 0; left: 0; width: 0; height: 0; z-index: 2147482000; }
  .cq-dot { position: absolute; box-sizing: border-box; width: 24px; height: 22px; padding: 0; line-height: 1; white-space: nowrap; border-radius: 11px; display: grid; place-items: center; transform: translate(-50%, -50%);
    background: var(--cq-acc); color: var(--cq-on); font-weight: 700; font-size: 10px; letter-spacing: -.03em; cursor: pointer; border: 2px solid var(--cq-edge);
    box-shadow: 0 2px 6px rgba(20,16,40,.35); font-family: system-ui, -apple-system, sans-serif; }
  .cq-dot.P0 { background: var(--cq-p0); } .cq-dot.P2 { background: var(--cq-p2); } .cq-dot.P3, .cq-dot.Minor { background: var(--cq-min); }
  .cq-dot:focus-visible { outline: 3px solid var(--cq-ink); outline-offset: 2px; }
  .cq-dot { transition: transform .12s ease, box-shadow .12s ease; }
  .cq-dot.hl { transform: translate(-50%, -50%) scale(1.16); box-shadow: 0 0 0 4px color-mix(in srgb, var(--rc, var(--cq-acc)) 26%, transparent), 0 2px 6px rgba(20,16,40,.35); }
  .cq-ring, .cq-rip { --rc: var(--cq-acc); }
  .cq-dot.P0, .cq-ring.P0, .cq-rip.P0 { --rc: var(--cq-p0); }
  .cq-dot.P2, .cq-ring.P2, .cq-rip.P2 { --rc: var(--cq-p2); }
  .cq-dot.P3, .cq-ring.P3, .cq-rip.P3, .cq-dot.Minor, .cq-ring.Minor, .cq-rip.Minor { --rc: var(--cq-min); }
  .cq-ring { position: absolute; border: 2px dashed var(--rc); border-radius: 8px; pointer-events: none; opacity: 0; transition: opacity .1s ease, box-shadow .12s ease; }
  .cq-ring.on { opacity: 1; box-shadow: 0 0 0 4px color-mix(in srgb, var(--rc) 15%, transparent); }
  #cq-fx { position: absolute; top: 0; left: 0; width: 0; height: 0; z-index: 2147482500; pointer-events: none; }
  .cq-rip { position: absolute; pointer-events: none; border: 1.5px solid var(--rc); animation: cq-rip 1.9s cubic-bezier(.22,.61,.36,1) both; }
  @keyframes cq-rip { from { opacity: .55; box-shadow: 0 0 0 0 color-mix(in srgb, var(--rc) 22%, transparent); }
    to { opacity: 0; box-shadow: 0 0 0 44px color-mix(in srgb, var(--rc) 0%, transparent); } }
  @media (prefers-reduced-motion: reduce) { .cq-rip { display: none; } .cq-dot, .cq-ring { transition: none; } }
  #cq-tip { position: absolute; z-index: 2147483001; max-width: 320px; background: var(--cq-bg); color: var(--cq-ink); border: 1px solid var(--cq-line);
    border-radius: 8px; padding: 10px 12px; box-shadow: 0 8px 24px rgba(20,16,40,.18); display: none; }
  #cq-tip b { display: block; font-size: 12px; margin-bottom: 3px; }
  html.cq-hide #cq-pins { display: none; }
  #cq-open { position: fixed; right: 14px; bottom: 14px; z-index: 2147483000; display: none; }
  html:not(.cq-open) #cq-open { display: block; }
  #cq-open button { font: 600 12px system-ui, sans-serif; background: var(--cq-acc); color: var(--cq-on); border: 0; border-radius: 999px; padding: 8px 14px; box-shadow: 0 4px 12px rgba(20,16,40,.25); cursor: pointer; }
  @media (max-width: 900px) { #cq-panel { width: min(${PANEL_W}px, 92vw); } }
  `;

  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); }
    for (const c of kids) if (c != null) e.append(c);
    return e;
  };

  function band(pct) { return pct >= 90 ? "Excellent" : pct >= 70 ? "Good" : pct >= 50 ? "Acceptable" : pct >= 30 ? "Poor" : "Critical"; }

  function start(input) {
    const D = typeof input === "function" ? input(helpers) : input;
    const ISSUES = D.issues || [];
    const issueOf = new Map(ISSUES.map((x) => [x.id, x]));
    const PINS = (D.pins || []).map((p) => ({ ...p, views: p.views && p.views.length ? p.views : ["*"], at: p.at || "right", _t: null, _miss: false }));
    const VIEWS = (D.views && D.views.list) || [];
    const viewById = new Map(VIEWS.map((v) => [v.id, v]));
    const H = document.documentElement;

    // ---- views ------------------------------------------------------------------------
    const hashHas = (want) => { const have = new URLSearchParams(location.hash.slice(1)); for (const [k, v] of new URLSearchParams(want)) if (have.get(k) !== v) return false; return true; };
    const viewNow = () => {
      if (!VIEWS.length) return null;
      if (D.views.current) { const c = D.views.current(); if (viewById.has(c)) return c; }
      const m = VIEWS.find((v) => v.hash && hashHas(v.hash));
      return m ? m.id : (D.views.default || VIEWS[0].id);
    };
    const onView = (p, v = viewNow()) => !VIEWS.length || p.views.includes("*") || p.views.includes(v);
    const viewLabel = (id) => (viewById.get(id) || { label: id }).label;
    function activate(id) {
      const v = viewById.get(id); if (!v) return false;
      const c = v.click && v.click();
      if (c) { c.click(); return true; }
      if (v.hash) { location.hash = v.hash; return true; }
      return false;
    }

    // ---- sticky and fixed headers: pins that scroll under one are hidden --------------
    let hdrCache = null;
    function headers() {
      if (D.header) return q(D.header).filter((e) => !inUi(e));
      if (hdrCache) return hdrCache;
      const out = [], walk = (n, depth) => {
        for (const c of n.children) {
          if (inUi(c)) continue;
          const cs = getComputedStyle(c);
          if (isHeaderBox(cs.position, parseFloat(cs.top), c.getBoundingClientRect(), innerWidth, innerHeight)) out.push(c);
          else if (depth < 4) walk(c, depth + 1);
        }
      };
      walk(document.body, 0);
      return (hdrCache = out);
    }
    const headerBottom = () => headers().reduce((b, e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.top <= 1 ? Math.max(b, r.bottom) : b; }, 0);
    const inHeader = (t) => headers().some((h) => h.contains(t));

    // ---- layers -----------------------------------------------------------------------
    document.head.append(el("style", { id: "cq-style" }, css));
    H.classList.add("cq-open");
    // dock only when the page reflows into the space left of the panel; a page with a fixed
    // width (a static snapshot, a min-width app) would scroll sideways, so the panel floats over it
    const dockCheck = () => {
      H.classList.remove("cq-dock");
      if (innerWidth < DOCK_AT) return;
      const open = H.classList.contains("cq-open"), before = H.scrollWidth;
      H.classList.add("cq-open", "cq-dock");
      const fits = H.scrollWidth <= Math.max(before, innerWidth) + 1;
      if (!open) H.classList.remove("cq-open");
      if (!fits) H.classList.remove("cq-dock");
    };
    dockCheck();
    const docked = () => H.classList.contains("cq-dock") && H.classList.contains("cq-open");
    const pinsLayer = el("div", { id: "cq-pins", class: "cq-ui" });
    const tip = el("div", { id: "cq-tip", class: "cq-ui", role: "tooltip" });
    const fx = el("div", { id: "cq-fx", class: "cq-ui" });
    document.body.append(pinsLayer, tip, fx);
    // the layers sit at the top left of their containing block, which a positioned body can offset;
    // measure #cq-fx, which "Hide circles" never takes out of layout
    const origin = () => { const r = fx.getBoundingClientRect(); return [r.left + scrollX, r.top + scrollY]; };

    const sevOf = (p) => issueOf.get(p.issue).severity;
    const showTip = (p, dot) => {
      const r = dot.getBoundingClientRect(); tip.textContent = "";
      tip.append(el("b", {}, `${p.label} · ${issueOf.get(p.issue).title}`), p.text);
      tip.style.display = "block";
      const w = tip.offsetWidth, edge = innerWidth - (docked() ? PANEL_W : 0) - 12;
      let left = r.right + scrollX + 8; if (left + w > scrollX + edge) left = r.left + scrollX - w - 8;
      const [ox, oy] = origin();
      tip.style.left = (Math.max(8, left) - ox) + "px"; tip.style.top = (r.top + scrollY - 4 - oy) + "px";
    };
    const hideTip = () => { tip.style.display = "none"; };

    const live = new Map(); // pin label -> { ring, dot, p, d }
    let hoverId = null, holdId = null, holdTimer = 0, lastSig = "";
    const setOutline = () => { for (const [n, o] of live) { const on = n === hoverId || n === holdId; o.ring.classList.toggle("on", on); o.dot.classList.toggle("hl", on); } };

    // fresh: find every target again (after a DOM change, a view switch, a resize).
    // Otherwise reuse the elements found last time and only measure them (scroll).
    function target(p, fresh) {
      if (!fresh) {
        if (p._t && p._t.isConnected && vis(p._t)) return p._t;
        if (p._miss) return null;
      }
      let t = null;
      try { t = p.find(); } catch (e) { console.warn(`[impeccable annotate] pin ${p.label}: find() threw: ${e.message}`); }
      t = vis(t) ? t : null;
      p._t = t; p._miss = !t;
      return t;
    }

    function place(fresh = true) {
      const used = new Map(), descs = [];
      const cw = H.clientWidth - (docked() ? PANEL_W : 0);
      if (fresh) hdrCache = null;
      for (const p of PINS) {
        if (!onView(p)) { p._t = null; p._miss = false; continue; }
        const t = target(p, fresh); if (!t) continue;
        let r = t.getBoundingClientRect();
        if (p.tight) { const rg = document.createRange(); rg.selectNodeContents(t); const tr = rg.getBoundingClientRect(); if (tr.width > 0) r = tr; }
        if (!p.tight && over(t)) r = { left: r.left, top: r.top, width: t.scrollWidth, height: r.height, right: r.left + t.scrollWidth };
        const k = used.get(t) || 0; used.set(t, k + 1);
        let x, y;
        if (p.at === "top") { x = r.left + r.width / 2 + scrollX + k * 28; y = r.top + scrollY; }
        else if (p.at === "top-right") { x = r.right + scrollX + 2 + k * 28; y = r.top + scrollY + 3; }
        else if (p.at === "left") { x = r.left + scrollX - 14 - k * 28; y = r.top + r.height / 2 + scrollY; }
        else if (p.at === "inside-right") { x = r.right + scrollX - 18 - k * 28; y = r.top + r.height / 2 + scrollY; }
        else { x = r.right + scrollX + 14 + k * 28; y = r.top + r.height / 2 + scrollY; }
        if (p.lift) { y -= 19; x -= 6; }
        x = Math.min(Math.max(14, x), scrollX + cw - 14);
        // the outline box: PAD of air around the target, kept on the page (a clipped target keeps its ring in view)
        const rl = Math.min(Math.max(scrollX + 1, r.left + scrollX - PAD), scrollX + cw - 13);
        const rt = Math.max(0, r.top + scrollY - PAD);
        const rw = Math.max(8, Math.min(r.left + scrollX + r.width + PAD - rl, scrollX + cw - rl - 5)); // 5: the 2px border each side, and 1px air
        descs.push({ p, x, y, rl, rt, rw, rh: r.top + scrollY + r.height + PAD - rt, hdr: inHeader(t) });
      }
      // rebuild the circles only when something moved: no flicker, and a running ripple is never cut
      const [ox, oy] = origin();
      const sig = `${Math.round(ox)},${Math.round(oy)}|` + descs.map((d) => [d.p.label, d.x, d.y, d.rl, d.rt, d.rw, d.rh].map((v) => (typeof v === "number" ? Math.round(v) : v)).join(",")).join("|");
      if (sig !== lastSig) {
        lastSig = sig; pinsLayer.textContent = ""; live.clear();
        for (const d of descs) {
          const p = d.p, sev = sevOf(p);
          const ring = el("div", { class: `cq-ring ${sev}` });
          Object.assign(ring.style, { left: (d.rl - ox) + "px", top: (d.rt - oy) + "px", width: d.rw + "px", height: d.rh + "px" });
          const dot = el("button", { class: `cq-dot ${sev}`, type: "button", "aria-label": `${p.label}: ${p.text}`, "data-n": p.label }, p.label);
          Object.assign(dot.style, { left: (d.x - ox) + "px", top: (d.y - oy) + "px" });
          const on = () => { hoverId = p.label; setOutline(); showTip(p, dot); }, off = () => { if (hoverId === p.label) hoverId = null; setOutline(); hideTip(); };
          dot.addEventListener("mouseenter", on); dot.addEventListener("mouseleave", off);
          dot.addEventListener("focus", on); dot.addEventListener("blur", off);
          dot.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); on(); ripple(live.get(p.label)); });
          dot._ring = ring; dot._hdr = d.hdr; pinsLayer.append(ring, dot); live.set(p.label, { ring, dot, p, d });
        }
      }
      setOutline(); updateCounts(); fade();
    }
    function fade() {
      const hb = headerBottom();
      for (const d of q(".cq-dot", pinsLayer)) {
        const hide = !d._hdr && d.getBoundingClientRect().top < hb + 2;
        d.style.visibility = hide ? "hidden" : ""; if (d._ring) d._ring.style.visibility = hide ? "hidden" : "";
      }
    }

    // click: one slow ripple spreading out from the element, in its own layer
    function ripple(o) {
      if (!o || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const d = o.d, e = el("div", { class: `cq-rip ${sevOf(o.p)}` }), [ox, oy] = origin();
      Object.assign(e.style, { left: (d.rl - ox) + "px", top: (d.rt - oy) + "px", width: d.rw + "px", height: d.rh + "px", borderRadius: "8px" });
      e.addEventListener("animationend", () => e.remove());
      fx.append(e);
    }

    // jump to a circle with no wait: place, scroll only if it is off screen (instantly), ripple in the same frame
    // a target clipped inside a scrolling box: scroll each such box first, innermost out
    const delta = (lo, hi, alo, ahi) => (lo < alo ? lo - alo - 16 : hi > ahi ? Math.max(0, Math.min(hi - ahi + 16, lo - alo - 16)) : 0);
    function intoBox(t) {
      for (let a = t.parentElement; a && a !== document.body && a !== H; a = a.parentElement) {
        const cs = getComputedStyle(a);
        const sx = a.scrollWidth > a.clientWidth + 1 && /(auto|scroll)/.test(cs.overflowX);
        const sy = a.scrollHeight > a.clientHeight + 1 && /(auto|scroll)/.test(cs.overflowY);
        if (!sx && !sy) continue;
        const ar = a.getBoundingClientRect(), tr = t.getBoundingClientRect();
        const dx = sx ? delta(tr.left, tr.right, ar.left, ar.right) : 0, dy = sy ? delta(tr.top, tr.bottom, ar.top, ar.bottom) : 0;
        if (dx || dy) a.scrollBy({ left: dx, top: dy, behavior: "instant" }); // instant: the ripple measures the target right after
      }
    }
    function reveal(p) {
      if (onView(p) && target(p, true)) intoBox(p._t);
      place(true);
      const o = live.get(p.label); if (!o) return false;
      const d = o.d, hb = headerBottom();
      const topV = d.rt - scrollY, botV = topV + d.rh;
      if (!d.hdr && (topV < hb + 24 || botV > innerHeight - 24)) { scrollTo({ top: Math.max(0, d.rt - innerHeight / 2 + d.rh / 2), behavior: "instant" }); place(false); }
      holdId = p.label; clearTimeout(holdTimer); holdTimer = setTimeout(() => { holdId = null; setOutline(); }, HOLD_MS);
      setOutline(); fade(); ripple(live.get(p.label));
      return true;
    }
    function go(p, chip) {
      if (!H.classList.contains("cq-dock")) H.classList.remove("cq-open");
      const now = viewNow();
      const target = !VIEWS.length || p.views.includes("*") || p.views.includes(now) ? now : p.views[0];
      if (target !== now) activate(target);
      let n = 0;
      const tryIt = () => {
        if (reveal(p)) { chip && chip.classList.remove("cq-miss"); return; }
        if (++n > RETRIES) { chip && chip.classList.add("cq-miss"); console.warn(`[impeccable annotate] pin ${p.label} not found${target ? ` on view ${target}` : ""}`); return; }
        requestAnimationFrame(tryIt);
      };
      tryIt();
    }

    // ---- panel ------------------------------------------------------------------------
    const list = el("div", { id: "cq-list" });
    for (const sev of SEVS) {
      const group = ISSUES.filter((x) => x.severity === sev);
      if (!group.length) continue;
      if (SEV_NAME[sev]) list.append(el("div", { class: "cq-group" }, `${sev} · ${SEV_NAME[sev]}`));
      for (const is of group) {
        const chips = el("div", { class: "cq-chips" });
        for (const p of PINS.filter((x) => x.issue === is.id)) {
          const where = !VIEWS.length ? "" : p.views.includes("*") ? "every view" : p.views.map(viewLabel).join(", ");
          const hov = (on) => () => { if (on) hoverId = p.label; else if (hoverId === p.label) hoverId = null; setOutline(); };
          const c = el("button", { class: "cq-chip", type: "button", "aria-label": `Show ${p.label}${where ? ` (${where})` : ""}: ${p.text}`,
            onmouseenter: hov(true), onmouseleave: hov(false), onfocus: hov(true), onblur: hov(false) },
          el("span", { class: `cq-dot ${is.severity}`, "aria-hidden": "true" }, p.label), where ? el("small", {}, where) : null);
          c.addEventListener("click", () => go(p, c));
          c.title = p.text; chips.append(c);
        }
        list.append(el("section", { class: "cq-issue" },
          el("h2", {}, el("span", { class: `cq-tag ${is.severity}` }, is.severity), is.title),
          is.why ? el("p", {}, is.why) : null, is.fix ? el("p", { class: "fix" }, is.fix) : null,
          is.cmd ? el("p", {}, "Command: ", el("code", {}, is.cmd)) : null, chips));
      }
    }
    const counter = el("span", { class: "legend" });
    function updateCounts() { const n = PINS.filter((p) => onView(p) && p._t).length; counter.textContent = `${n} marked on this view · ${PINS.length} in all`; }

    const S = D.score || {};
    const pct = S.max ? Math.round((S.now / S.max) * 100) : null;
    const scoreRow = S.max ? el("div", { class: "score" }, el("b", {}, `${S.now}/${S.max}`),
      S.was != null ? el("span", { class: "was-note" }, `was ${S.was}/${S.wasMax || S.max}${S.wasDate ? ` on ${S.wasDate}` : ""}`) : null) : null;
    let meter = null;
    if (S.max) {
      const now = el("i", { class: "now" }); now.style.width = pct + "%";
      const kids = [now];
      if (S.was != null) { const was = el("i", { class: "was" }); was.style.left = ((S.was / (S.wasMax || S.max)) * 100) + "%"; kids.push(was); }
      meter = el("div", { class: "meter", title: `Bar: ${S.now}/${S.max} now.${S.was != null ? ` Tick: ${S.was}/${S.wasMax || S.max} before.` : ""}` }, ...kids);
    }
    const hint = "Click a numbered chip to jump to its circle (on a narrow window the panel closes so you can see it; “Critique notes” reopens it). Hover a circle for its note.";
    const panel = el("aside", { id: "cq-panel", class: "cq-ui", "aria-label": "Critique notes" },
      el("header", {},
        el("h1", {}, D.title || document.title || "Critique"),
        el("div", { class: "k" }, `Impeccable critique${D.date ? ` · ${D.date}` : ""}`),
        scoreRow, meter,
        el("div", { class: "legend" }, pct != null ? `${S.band || band(pct)} band (${pct} %). ${hint}` : hint),
        el("div", { class: "tools" },
          el("button", { type: "button", onclick: (e) => { const h = H.classList.toggle("cq-hide"); e.target.textContent = h ? "Show circles" : "Hide circles"; if (!h) requestAnimationFrame(() => place(true)); } }, "Hide circles"),
          el("button", { type: "button", onclick: () => { H.classList.remove("cq-open"); requestAnimationFrame(() => place(true)); } }, "Close panel"),
          counter)),
      list);
    const reopen = el("div", { id: "cq-open", class: "cq-ui" }, el("button", { type: "button", onclick: () => { H.classList.add("cq-open"); requestAnimationFrame(() => place(true)); } }, "Critique notes"));
    document.body.append(panel, reopen);

    // ---- keep the pins on their elements as the page redraws, one layout per frame -----
    let raf = 0, rafFresh = false;
    const later = (fresh = true) => { rafFresh = rafFresh || fresh; if (raf) return; raf = requestAnimationFrame(() => { raf = 0; const f = rafFresh; rafFresh = false; place(f); }); };
    new MutationObserver((ms) => { if (ms.some((m) => !inUi(m.target.nodeType === 1 ? m.target : m.target.parentElement || document.body))) later(true); })
      .observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ["hidden", "class", "style", "open", "aria-hidden", "aria-selected", "aria-current", "aria-expanded"] });
    // capture: scrolling inside a box moves its pins too
    addEventListener("scroll", () => later(false), { passive: true, capture: true });
    addEventListener("hashchange", () => later(true)); addEventListener("popstate", () => later(true));
    addEventListener("resize", () => { dockCheck(); later(true); });
    addEventListener("toggle", () => later(true), true);
    // images and fonts that finish loading move targets without a DOM mutation
    addEventListener("load", () => later(true), true);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => later(true));
    if (window.ResizeObserver) new ResizeObserver(() => later(true)).observe(document.body);
    requestAnimationFrame(() => requestAnimationFrame(() => place(true)));

    // ---- verification: does every pin find a visible element on each of its views? ----
    // the hidden circle's own spot is in the window, and what paints there is not a detected header
    const notUnderHeader = (dot) => {
      const r = dot.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
      const top = document.elementsFromPoint(x, y).find((e) => !inUi(e));
      return !top || !headers().some((h) => h.contains(top));
    };
    const frames = (n) => new Promise((res) => { let k = 0; const f = () => (++k >= n ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); });
    async function check() {
      const startView = viewNow(), rows = [];
      const ids = VIEWS.length ? VIEWS.map((v) => v.id) : [null];
      for (const v of ids) {
        if (v !== null && v !== viewNow()) { activate(v); for (let i = 0; i < RETRIES && viewNow() !== v; i++) await frames(1); }
        if (v !== null && viewNow() !== v) {
          rows.push({ label: null, issue: null, view: v, found: false, reason: "view did not open" });
          for (const p of PINS) if (onView(p, v)) rows.push({ label: p.label, issue: p.issue, view: v, found: false, reason: "view did not open" });
          continue;
        }
        await frames(2);
        for (const p of PINS) {
          if (v !== null && !onView(p, v)) continue;
          let t = null; try { t = p.find(); } catch { /* reported as not found */ }
          rows.push({ label: p.label, issue: p.issue, view: v, found: vis(t) });
        }
        // a circle that fade() hid where no detected header paints: a wrong header
        place(true);
        for (const { dot, p } of live.values()) {
          if (dot.style.visibility === "hidden" && notUnderHeader(dot)) rows.push({ label: p.label, issue: p.issue, view: v, found: true, hidden: true, reason: "circle hidden where no detected header covers it" });
        }
      }
      if (startView !== null && viewNow() !== startView) { activate(startView); await frames(3); }
      place(true);
      const unresolved = rows.filter((r) => !r.found || r.hidden);
      return { pins: PINS.length, checks: rows.length, unresolved, labelsUnresolved: [...new Set(unresolved.filter((r) => r.label).map((r) => r.label))] };
    }
    api.check = check;
    return api;
  }

  const api = (input) => start(input);
  api.helpers = helpers;
  api.isHeaderBox = isHeaderBox; // for tests/critique-annotate.test.mjs
  window.__impeccableAnnotate = api;
})();
