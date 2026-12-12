// Static DOM snapshot of a live, loaded tab. Local addition (docs/third-party-skills.md).
// critique-snapshot-receive.mjs writes this function, with its endpoint filled in,
// to a file whose text an agent passes to a page-evaluate tool (Chrome DevTools MCP
// evaluate_script, Playwright page.evaluate). It POSTs the page's HTML to that
// endpoint and returns only a short summary: the HTML (often 2-7 MB) must not pass
// through the agent's context. See reference/critique.md, "Annotated Critique Page".
async (endpoint) => {
  const base = document.baseURI;
  const abs = (u, from = base) => { try { return new URL(u, from).href; } catch { return u; } };
  const isAbs = (u) => /^(?:[a-z][a-z0-9+.-]*:|#)/i.test(u.trim());
  const cssUrls = (text, from) => text.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (m, q, u) => (isAbs(u) ? m : `url("${abs(u, from)}")`));
  // srcset candidates: a URL is a run of non-space characters (a data: URL holds commas), then descriptors up to a comma
  const srcset = (s) => {
    const list = []; let i = 0;
    while (i < s.length) {
      while (i < s.length && /[\s,]/.test(s[i])) i++;
      if (i >= s.length) break;
      let j = i; while (j < s.length && !/\s/.test(s[j])) j++;
      let url = s.slice(i, j), d = "";
      if (/,$/.test(url)) url = url.replace(/,+$/, "");
      else { let k = s.indexOf(",", j); if (k < 0) k = s.length; d = s.slice(j, k).trim(); j = k; }
      list.push([url, d]); i = j;
    }
    return list;
  };
  const out = { sheets: 0, unreadableSheets: [], canvases: 0, taintedCanvases: 0, fontsInlined: 0, fontsFailed: [], scroller: null, width: innerWidth, height: innerHeight };

  // 1. Every CSSOM rule. CSS-in-JS (emotion, styled-components) adds rules with
  // insertRule, so its <style> tags are empty and copying the tags loses the styles.
  const fontCache = new Map();
  const dataUrl = async (u) => {
    if (!fontCache.has(u)) fontCache.set(u, (async () => {
      const res = await fetch(u, { credentials: "same-origin" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      return await new Promise((ok, no) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = () => no(fr.error); fr.readAsDataURL(blob); });
    })());
    return fontCache.get(u);
  };
  // fonts from another origin are blocked under file://, so each @font-face url() becomes a data: URI
  const inlineFonts = async (text) => {
    const parts = [], re = /url\("([^"]+)"\)/g; let last = 0, m;
    while ((m = re.exec(text))) {
      parts.push(text.slice(last, m.index)); last = re.lastIndex;
      if (m[1].startsWith("data:")) { parts.push(m[0]); continue; }
      try { parts.push(`url("${await dataUrl(m[1])}")`); out.fontsInlined++; } catch (e) { parts.push(m[0]); out.fontsFailed.push(`${m[1]}: ${e.message}`); }
    }
    return parts.join("") + text.slice(last);
  };
  const GROUPS = /^CSS(Media|Supports|LayerBlock|Container|Scope|StartingStyle)Rule$/;
  const ruleText = async (rules, from) => {
    const acc = [];
    for (const r of rules) {
      const kind = r.constructor.name;
      let t;
      if (kind === "CSSFontFaceRule") t = await inlineFonts(cssUrls(r.cssText, from));
      else if (kind === "CSSImportRule") {
        // an imported sheet's rules go in place of the @import, so its fonts are inlined too
        let sub = null; try { sub = r.styleSheet && r.styleSheet.cssRules; } catch { sub = null; }
        if (sub) {
          t = await ruleText(sub, r.styleSheet.href || from);
          const media = r.media && r.media.mediaText;
          if (media && media !== "all") t = `@media ${media} {\n${t}\n}`;
          if (r.layerName != null) t = `@layer${r.layerName ? " " + r.layerName : ""} {\n${t}\n}`;
        } else t = cssUrls(r.cssText, from);
      } else if (GROUPS.test(kind) && /@font-face/i.test(r.cssText)) {
        // a grouping rule that holds an @font-face: rebuild it around its inlined rules
        t = `${r.cssText.slice(0, r.cssText.indexOf("{"))}{\n${await ruleText(r.cssRules, from)}\n}`;
      } else t = cssUrls(r.cssText, from);
      acc.push(t);
    }
    return acc.join("\n");
  };
  // one element per sheet, in cascade order: an @import counts only at the top of its own sheet,
  // and a sheet that cannot be read stays a <link> in its place
  const sheetEls = [];
  for (const s of [...document.styleSheets, ...(document.adoptedStyleSheets || [])]) {
    if (s.disabled) continue;
    const media = s.media && s.media.mediaText;
    let rules; try { rules = s.cssRules; } catch { rules = null; }
    let e;
    if (!rules) {
      if (!s.href) continue;
      out.unreadableSheets.push(s.href);
      e = Object.assign(document.createElement("link"), { rel: "stylesheet", href: s.href });
    } else {
      out.sheets++;
      e = document.createElement("style");
      e.textContent = await ruleText(rules, s.href || base);
    }
    if (media && media !== "all") e.setAttribute("media", media);
    e.setAttribute("data-cq-snapshot", "");
    sheetEls.push(e);
  }

  // 2. Mark the live elements whose state the clone needs, clone, then unmark.
  const live = [...document.querySelectorAll("canvas, input, textarea, select")];
  // the scrolled content: the largest box that scrolls vertically
  let scroller = null, area = 0;
  for (const e of document.querySelectorAll("body *")) {
    if (e.scrollHeight <= e.clientHeight + 1) continue;
    if (!/(auto|scroll|overlay)/.test(getComputedStyle(e).overflowY)) continue;
    const a = e.clientWidth * e.clientHeight; if (a > area) { area = a; scroller = e; }
  }
  const sticky = scroller ? [...scroller.querySelectorAll("*")].filter((e) => getComputedStyle(e).position === "sticky") : [];
  const marked = [...new Set([...live, ...sticky, ...(scroller ? [scroller] : [])])]; // one marker per element
  marked.forEach((e, i) => e.setAttribute("data-cq-snap", String(i)));
  const H = document.documentElement.cloneNode(true);
  marked.forEach((e) => e.removeAttribute("data-cq-snap"));
  const twin = (e) => H.querySelector(`[data-cq-snap="${marked.indexOf(e)}"]`);

  for (const c of live) {
    const t = twin(c); if (!t) continue;
    if (c.tagName === "CANVAS") {
      out.canvases++;
      const r = c.getBoundingClientRect(), img = document.createElement("img");
      // keep id, class, aria-* and data-*: pins and the page's own CSS find the image by them
      for (const a of t.attributes) if (!/^(width|height)$/i.test(a.name)) img.setAttribute(a.name, a.value);
      img.setAttribute("style", (c.getAttribute("style") || "") + `;width:${r.width}px;height:${r.height}px`);
      try { img.src = c.toDataURL(); } catch { out.taintedCanvases++; img.alt = "canvas (tainted, not copied)"; }
      t.replaceWith(img);
    } else if (c.tagName === "TEXTAREA") t.textContent = c.value;
    else if (c.tagName === "SELECT") [...t.options].forEach((o, i) => o.toggleAttribute("selected", c.options[i] && c.options[i].selected));
    else if (c.type === "checkbox" || c.type === "radio") t.toggleAttribute("checked", c.checked);
    // never write a password or a hidden input (CSRF tokens, private form state) into the copy
    else if (c.type === "password" || c.type === "hidden") t.removeAttribute("value");
    else if (c.type !== "file") t.setAttribute("value", c.value);
  }
  // 3. The document scrolls instead of an inner box: the copy has no app code to scroll it.
  if (scroller) {
    out.scroller = scroller.tagName.toLowerCase() + (scroller.id ? "#" + scroller.id : "");
    // a fixed or absolute app shell would stay put while the document scrolls: put it in the flow
    for (let o = scroller, t = twin(scroller); o && t && t !== H; o = o.parentElement, t = t.parentElement) {
      const flow = /^(fixed|absolute)$/.test(getComputedStyle(o).position) ? ";position:relative!important;inset:auto!important" : "";
      t.style.cssText += ";overflow:visible!important;height:auto!important;max-height:none!important" + flow;
    }
    for (const s of sticky) { const t = twin(s); if (t) t.style.cssText += ";position:relative!important;top:auto!important"; }
  }
  H.querySelectorAll("[data-cq-snap]").forEach((e) => e.removeAttribute("data-cq-snap"));

  // 4. No app code, no live styles twice, no base that moves the copy's URLs.
  // every http-equiv <meta> acts when the copy opens (a refresh navigates away, a Content-Security-Policy
  // blocks the copy's own inline style and the annotation scripts); the Content-Type <meta> is added below.
  // A CSRF or XSRF token <meta> (csrf-token, csrf-param) is a credential.
  H.querySelectorAll("meta[http-equiv], meta[name]").forEach((e) => {
    if (e.hasAttribute("http-equiv") || /csrf|xsrf/i.test(e.getAttribute("name"))) e.remove();
  });
  H.querySelectorAll("script, style, base, link").forEach((e) => {
    if (e.tagName !== "LINK" || /(^|\s)(stylesheet|preload|modulepreload|prefetch|manifest|icon)(\s|$)/i.test(e.rel)) e.remove();
  });
  for (const e of H.querySelectorAll("*")) for (const a of [...e.attributes]) if (/^on/i.test(a.name)) e.removeAttribute(a.name);
  // a frame would load its page or run its srcdoc when the copy opens: keep it as an empty box
  H.querySelectorAll("iframe, frame").forEach((e) => { e.removeAttribute("src"); e.removeAttribute("srcdoc"); });
  // 5. Absolute URLs: the copy is opened from another directory.
  for (const e of H.querySelectorAll("[src], [href], [poster], [action], [srcset], [style]")) {
    for (const a of ["src", "href", "poster", "action"]) { const v = e.getAttribute(a); if (v && !isAbs(v)) e.setAttribute(a, abs(v)); }
    const ss = e.getAttribute("srcset");
    if (ss) e.setAttribute("srcset", srcset(ss).map(([u, d]) => [isAbs(u) ? u : abs(u), d].filter(Boolean).join(" ")).join(", "));
    const st = e.getAttribute("style"); if (st && st.includes("url(")) e.setAttribute("style", cssUrls(st, base));
  }
  const head = H.querySelector("head") || H.insertBefore(document.createElement("head"), H.firstChild);
  head.prepend(Object.assign(document.createElement("meta"), { httpEquiv: "Content-Type", content: "text/html; charset=utf-8" }));
  head.append(...sheetEls);

  const html = "<!doctype html>\n" + H.outerHTML;
  out.bytes = new Blob([html]).size;
  const res = await fetch(endpoint, { method: "POST", body: html, headers: { "content-type": "text/plain;charset=utf-8" } });
  out.status = res.status;
  out.saved = res.ok ? (await res.json()).wrote : await res.text();
  return out;
}
