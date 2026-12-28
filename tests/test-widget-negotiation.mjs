// Standalone behavior tests for the vendored widget: the unconditional mount +
// the S5 (cinatra#1221) parent↔iframe embed bridge at PROTOCOL 2 (cinatra#2674).
//
// Runs under plain `node tests/test-widget-negotiation.mjs` — no jsdom, no
// bundler, no WordPress. Exit code 0 = all pass, 1 = a failure. Mirrors the
// spirit of tests/test-token-broker.php (a dependency-free behavior harness).
//
// WHAT PROTOCOL 2 CHANGED HERE, AND WHY MOST OF THIS FILE IS AN ABSENCE PROOF.
// This suite used to DRIVE the hosted-PKCE sign-in: click "Sign in with Cinatra",
// deliver the popup callback, watch the `cwu_` come back through the plugin's own
// broker, then assert the BOOTSTRAP carried `cit_` + `cwu_` into the frame. Every
// one of those assertions described the defect cinatra#2674 removes — the website
// being a party to the person's sign-in and a holder of their bearer.
//
// So they are FLIPPED, not deleted. The same drives now assert:
//   - the widget makes NO network request, ever (no broker, no relay, no mint);
//   - it opens NO window (the sign-in popup belongs to the frame);
//   - the ONE inbound message is `cinatra.embed.context` at version literal 2,
//     carrying PUBLIC SELECTORS and NO credential field of any kind;
//   - a protocol-1 READY cannot negotiate — no downgrade path back to a
//     credential-bearing bootstrap;
//   - a refused send happens exactly ONCE (no retry storm).
// The credential-EGRESS guarantee (nothing credential-shaped can leave, at any
// depth, with a positive control) is pinned separately in
// tests/test-no-credential-egress.mjs.
//
// Still covered, unchanged in substance: unconditional mount, origin +
// source-window binding, one context per frame, the resize clamp, apply_intent
// permission/XOR/LRU discipline with no egress and no reload (#1214), and the
// §12b port transport.

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WIDGET_SRC = fs.readFileSync(
  path.join(__dirname, "..", "assets", "cinatra-widget.js"),
  "utf8",
);

const FALLBACK_CSS = fs.readFileSync(path.join(__dirname, "..", "assets", "cinatra-fallback.css"), "utf8");

const INSTANCE_ORIGIN = "https://instance.example";
const ID_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;

let failures = 0;
function check(label, cond) {
  if (cond) {
    console.log(`  PASS  ${label}`);
  } else {
    console.log(`  FAIL  ${label}`);
    failures++;
  }
}

// ---------------------------------------------------------------------------
// Minimal DOM/window shim. Records attachShadow, the data-cinatra-mounted marker,
// the mounted iframe (sandbox attr + src + contentWindow), the frame window's
// postMessage sink (context capture), any window.open attempt (which must never
// happen), any fetch (which must never happen), and the WordPress wp.data
// invalidation sink (apply refresh).
// ---------------------------------------------------------------------------
/** A Map-backed `localStorage`, enough for getItem/setItem/removeItem. */
function makeStorageStub(seed) {
  const map = new Map(Object.entries(seed || {}));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    _map: map,
  };
}

function makeEnv(fetchImpl, sharedRoot, captured, configOverrides, windowOverrides) {
  let attachShadowCount = 0;
  let randCalls = 0;
  const messageListeners = []; // window 'message' listeners (the bridge only)
  const openedWindows = [];    // MUST stay empty: the frame owns the sign-in popup

  function makeStubEl(isRoot, tag) {
    const el = {
      _tag: tag || "div",
      style: {},
      dataset: {},
      shadowRoot: null,
      classList: { add() {}, remove() {}, contains() { return false; } },
      attributes: {},
      children: [],
      parentNode: null,
      _clickHandlers: [],
      _loadHandlers: [],
      _mousedownHandlers: [],
      set className(v) {
        this._className = v;
        if (captured) { captured.byClass[v] = this; }
      },
      get className() { return this._className; },
      set textContent(v) { this._textContent = v; },
      get textContent() { return this._textContent; },
      setAttribute(k, v) {
        this.attributes[k] = v;
        if (captured && this._tag === "iframe" && k === "src") { captured.iframeSrc = v; }
      },
      getAttribute(k) { return this.attributes[k]; },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      removeChild(c) {
        const i = this.children.indexOf(c);
        if (i !== -1) this.children.splice(i, 1);
        c.parentNode = null;
        return c;
      },
      addEventListener(type, handler) {
        if (type === "click") {
          this._clickHandlers.push(handler);
          if (captured) { captured.clickHandlers.push(handler); }
        } else if (type === "load") {
          this._loadHandlers.push(handler);
        } else if (type === "mousedown") {
          this._mousedownHandlers.push(handler);
        }
      },
      removeEventListener() {},
      querySelector() { return null; },
      attachShadow() {
        attachShadowCount++;
        const sh = makeStubEl(false);
        if (isRoot) { this.shadowRoot = sh; }
        return sh;
      },
      // Records each call of focus(), the focusVisible it was handed, and whether the
      // element and its parents were displayed then. No focus and no ring is modelled.
      focus(options) {
        let shown = true;
        for (let el = this; el; el = el.parentNode) { if (el.style.display === "none") shown = false; }
        if (captured) { captured.focused.push({ el: this, shown, ring: options && options.focusVisible }); }
      },
      getBoundingClientRect() {
        return (captured && captured.rectOf && captured.rectOf(this)) || { left: 0, top: 0, width: 0, height: 0 };
      },
    };
    if ((tag || "div") === "iframe") {
      // The frame window: the bridge captures it as `frameWindow` and posts the
      // CONTEXT message to it (addressed to the Cinatra origin). Record every post.
      el.contentWindow = {
        postMessage(msg, targetOrigin) {
          if (captured) { captured.windowPosts.push({ msg, targetOrigin }); }
        },
      };
      if (captured) { captured.iframeEl = el; }
    }
    return el;
  }

  const rootEl = sharedRoot || makeStubEl(true);

  const documentStub = {
    getElementById(id) { return id === "cinatra-root" ? rootEl : null; },
    createElement(tag) { return makeStubEl(false, tag); },
    createElementNS() { return makeStubEl(false, "svg"); },
    querySelector() { return null; },
    addEventListener(type, handler, capture) {
      if (captured) {
        (captured.documentHandlers[type] = captured.documentHandlers[type] || []).push(handler);
        captured.documentCaptures[type] = capture === true;
      }
    },
    head: makeStubEl(),
    body: makeStubEl(),
    readyState: "complete",
  };

  const sandbox = {
    window: {
      CinatraConfig: Object.assign(
        {
          cinatraUrl: INSTANCE_ORIGIN,
          instanceId: "i1",
          siteId: "site_123",
          mcpAdapterActive: true,
        },
        configOverrides || {},
      ),
      innerWidth: 1280,
      innerHeight: 800,
      // wp-admin publishes the signed-in CMS user here (`wp_user_settings`); the
      // widget uses it ONLY as the user half of the thread-storage key. A test
      // that wants "no user" overrides it away.
      userSettings: { uid: "7" },
      // Web storage, present and Map-backed. The widget's ONE persistence
      // channel (the remembered thread id) needs a real store to be measured on;
      // a test that wants "no storage" overrides this with a throwing getter.
      localStorage: makeStorageStub(),
      location: { href: "https://site.example/wp-admin/", reload() {} },
      typenow: "post",
      addEventListener(type, handler) {
        if (type === "message") { messageListeners.push(handler); }
        if (type === "resize" && captured) { captured.resizeHandlers.push(handler); }
      },
      removeEventListener(type, handler) {
        if (type === "message") {
          const i = messageListeners.indexOf(handler);
          if (i !== -1) messageListeners.splice(i, 1);
        }
      },
      // Present but forbidden: the widget must never call this. Recorded so the
      // "no popup on the CMS origin" assertion has something to be false about.
      open(url) { const w = { url, closed: false, close() { this.closed = true; } }; openedWindows.push(w); return w; },
      crypto: {
        // Deterministic but VARYING across calls. A fixed byte pattern would make
        // two successive correlationId mints IDENTICAL, and the assertion that a
        // replacement document is given a FRESH correlationId could then never
        // fail — it would pass on a widget that reused the retired epoch's id.
        getRandomValues(arr) {
          for (let i = 0; i < arr.length; i++) { arr[i] = (i * 7 + 3 + randCalls * 31) & 0xff; }
          randCalls++;
          return arr;
        },
      },
    },
    document: documentStub,
    console,
    fetch: fetchImpl,
    setTimeout: () => { return 0; },
    clearTimeout: () => {},
    setInterval: () => { return 0; },
    clearInterval: () => {},
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    TextEncoder,
    Object, Array, JSON, Promise, Date, Math, String, Number, Uint8Array, isFinite,
    URL,
  };
  // DESCRIPTORS, not values: a test installs a THROWING `localStorage` getter to
  // stand in for a private window / disabled storage, and `Object.assign` would
  // invoke that getter here (throwing inside the harness) instead of leaving it
  // for the widget to trip over.
  Object.defineProperties(sandbox.window, Object.getOwnPropertyDescriptors(windowOverrides || {}));
  sandbox.crypto = sandbox.window.crypto;
  sandbox.window.document = documentStub;
  sandbox.globalThis = sandbox;
  return {
    sandbox, rootEl,
    attachShadowCount: () => attachShadowCount,
    messageListeners, openedWindows,
  };
}

async function flush(n) { for (let i = 0; i < (n || 20); i++) { await Promise.resolve(); } }

function newCaptured() {
  return { focused: [], documentHandlers: {}, documentCaptures: {}, resizeHandlers: [], clickHandlers: [], byClass: {}, iframeEl: null, iframeSrc: null, windowPosts: [], invalidations: [] };
}

// Boot the IIFE and settle the microtask queue. The shell mounts synchronously;
// `fetchImpl` is a spy so a test can assert the shell issued NO request at all.
async function boot(fetchImpl, sharedRoot) {
  const captured = newCaptured();
  const env = makeEnv(fetchImpl, sharedRoot, captured);
  vm.runInNewContext(WIDGET_SRC, env.sandbox, { filename: "cinatra-widget.js" });
  await flush();
  return {
    env, captured,
    mounted: env.rootEl.dataset.cinatraMounted === "true",
    attachShadow: env.attachShadowCount() > 0,
    attachShadowCount: env.attachShadowCount(),
  };
}

// The WordPress editor data layer: canUser (edit permission), getCurrentPostId +
// getEditedPostAttribute (canonical resource), invalidateResolution (the in-place
// draft refresh sink). The apply path must route through THIS, never egress.
function installWpDataLayer(env, captured) {
  env.sandbox.window.wp = {
    data: {
      select(store) {
        if (store === "core") { return { canUser() { return true; } }; }
        if (store === "core/editor") {
          return { getCurrentPostId() { return 5; }, getEditedPostAttribute() { return "draft"; } };
        }
        return {};
      },
      dispatch(store) {
        if (store === "core") {
          return { invalidateResolution(sel, args) { captured.invalidations.push({ sel, args }); } };
        }
        return {};
      },
    },
  };
}

// Boot a fresh widget, OPEN the panel (a plain user gesture — the frame mounts
// lazily on first open, so a third-party iframe never loads on an admin page the
// person did not ask it to), and return everything a bridge drive needs. There is
// no login prefix any more: the frame decides whether the person is signed in.
async function bootOpenedBridge(configOverrides, windowOverrides) {
  const fetched = [];
  const fetchImpl = (url) => { fetched.push(String(url)); return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}), text: () => Promise.resolve("") }); };
  const captured = newCaptured();
  const env = makeEnv(fetchImpl, undefined, captured, configOverrides, windowOverrides);
  installWpDataLayer(env, captured);
  vm.runInNewContext(WIDGET_SRC, env.sandbox, { filename: "cinatra-widget.js" });
  await flush();
  const preOpenIframe = captured.iframeEl;
  const circle = captured.byClass["cw-circle"];
  for (const h of (circle ? circle._clickHandlers : [])) { try { h({}); } catch (_) {} }
  await flush();
  const iframe = captured.iframeEl;
  const frameWin = iframe && iframe.contentWindow;
  const deliverToWindow = (ev) => { for (const l of env.messageListeners) { try { l(ev); } catch (_) {} } };
  return { env, captured, fetched, preOpenIframe, iframe, frameWin, deliverToWindow };
}

// A synchronous MessagePort double for the §12b transport: records posts (a port
// send carries NO targetOrigin), supports onmessage-assignment (a real port
// implicitly starts on onmessage set) + addEventListener/start/close, and lets a
// test simulate the iframe posting an uplink to the parent over the entangled port.
function makePortStub() {
  const port = {
    posts: [],
    onmessage: null,
    closed: false,
    _listeners: [],
    postMessage(msg) { port.posts.push(msg); },
    addEventListener(t, fn) { if (t === "message") port._listeners.push(fn); },
    removeEventListener(t, fn) { if (t === "message") { const i = port._listeners.indexOf(fn); if (i !== -1) port._listeners.splice(i, 1); } },
    start() {},
    close() { port.closed = true; },
    _fromIframe(data) {
      const ev = { data };
      if (typeof port.onmessage === "function") port.onmessage(ev);
      for (const l of port._listeners.slice()) l(ev);
    },
  };
  return port;
}

const readyMsg = (nonce, seq) => ({
  type: "cinatra.embed.ready",
  protocolVersion: 2,
  nonce,
  seq: seq || 0,
});

async function main() {
  console.log("widget unconditional mount + §12 embed bridge (protocol 2)");

  // -------------------------------------------------------------------------
  // UNCONDITIONAL MOUNT. The shell runs no pre-flight (the AG-UI capability
  // handshake is the iframe's, against the unified broker) and no sign-in
  // (cinatra#2674, the frame's). So it mounts on boot and asks the network for
  // nothing whatsoever.
  // -------------------------------------------------------------------------
  {
    const fetches = [];
    const r = await boot((url) => { fetches.push(String(url)); return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }); });
    check("boot -> MOUNTS unconditionally (attachShadow)", r.mounted && r.attachShadow);
    check(
      "boot -> makes NO network request at all (no capabilities, no token broker, no sign-in relay)",
      fetches.length === 0,
    );
    check("boot -> mounts NO iframe before the panel is opened", !r.captured.iframeEl);
    check("boot -> opens NO window (the sign-in popup belongs to the frame)", r.env.openedWindows.length === 0);
    check(
      "boot -> installs exactly ONE window message listener (the bridge; no auth-popup listener)",
      r.env.messageListeners.length === 0,
    );
  }
  {
    // Nothing to abort on: even a fetch implementation that rejects every call
    // cannot affect a shell that never calls it.
    const r = await boot(() => Promise.reject(new Error("network down")));
    check("every network call rejects -> STILL MOUNTS (nothing is fetched)", r.mounted && r.attachShadow);
  }
  {
    const first = await boot(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }));
    const second = await boot(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }), first.env.rootEl);
    check(
      "duplicate include -> mounts exactly once (attachShadow called once total)",
      first.mounted && first.env.rootEl.dataset.cinatraMounted === "true" &&
        (first.attachShadowCount + second.attachShadowCount) === 1,
    );
  }

  // -------------------------------------------------------------------------
  // §12 BRIDGE — one end-to-end drive over the WINDOW transport.
  // -------------------------------------------------------------------------
  {
    const drive = await bootOpenedBridge();
    const { env, captured, fetched, preOpenIframe, iframe, frameWin, deliverToWindow } = drive;

    // (1) The frame mounts on the first OPEN, not at boot, and it is sandboxed,
    //     framed at /embed/assistant with the public disambiguators only.
    const src = captured.iframeSrc || "";
    const sandboxAttr = iframe ? iframe.getAttribute("sandbox") : "";
    const sandboxTokens = String(sandboxAttr || "").split(/\s+/).filter(Boolean);
    const srcOk = src.indexOf(INSTANCE_ORIGIN + "/embed/assistant") === 0 &&
      src.indexOf("instanceId=i1") !== -1 && src.indexOf("assistant=wordpress") !== -1;
    const noTokenInUrl = src.indexOf("cit_") === -1 && src.indexOf("cwu_") === -1 &&
      src.toLowerCase().indexOf("token") === -1;
    check(
      "open -> iframe framed at /embed/assistant (public disambiguators only, nothing token-shaped)",
      !preOpenIframe && !!iframe && srcOk && noTokenInUrl,
    );
    // The sandbox is asserted as an EXACT token set, in both directions. The two
    // popup grants are REQUIRED at protocol 2 — the frame calls window.open() for
    // the hosted sign-in, and without them nobody can ever sign in — while every
    // escalation the frame does not need stays DENIED. Asserting the set rather
    // than a substring means both a silent removal and a silent widening are red.
    const REQUIRED_SANDBOX = [
      "allow-scripts",
      "allow-same-origin",
      "allow-popups",                   // the frame opens the hosted sign-in
      "allow-popups-to-escape-sandbox", // ...as an ORDINARY top-level Cinatra window
    ];
    const FORBIDDEN_SANDBOX = [
      "allow-top-navigation",
      "allow-top-navigation-by-user-activation",
      "allow-top-navigation-to-custom-protocols",
      "allow-forms",
      "allow-modals",
      "allow-downloads",
      "allow-pointer-lock",
      "allow-presentation",
      "allow-orientation-lock",
    ];
    check(
      "open -> the sandbox grants EXACTLY the four tokens the frame-owned sign-in needs",
      sandboxTokens.length === REQUIRED_SANDBOX.length &&
        REQUIRED_SANDBOX.every((t) => sandboxTokens.includes(t)),
    );
    check(
      "open -> the sandbox grants NO other escalation (no top-nav/forms/modals/downloads)",
      FORBIDDEN_SANDBOX.every((t) => !sandboxTokens.includes(t)),
    );
    check("open -> still no network request and still no window opened", fetched.length === 0 && env.openedWindows.length === 0);

    // (2) READY from a SPOOFED origin / SPOOFED source-window is IGNORED.
    deliverToWindow({ origin: "https://evil.example", source: frameWin, data: readyMsg("nonce0123456789abcdef012") });
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: { not: "the frame" }, data: readyMsg("nonce0123456789abcdef012") });
    await flush();
    check("bridge: READY from wrong origin OR wrong source-window is IGNORED (nothing posted)", captured.windowPosts.length === 0);

    // (3) A PROTOCOL-1 READY cannot negotiate. This is the migration rule made
    //     testable: there is no downgrade path from protocol 2 back to the
    //     credential-bearing bootstrap, so an unmigrated frame simply gets
    //     nothing rather than a v1 exchange.
    deliverToWindow({
      origin: INSTANCE_ORIGIN,
      source: frameWin,
      data: { type: "cinatra.embed.ready", protocolVersion: 1, nonce: "v1Nonce0123456789abcdef0", seq: 0 },
    });
    await flush();
    check("bridge: a PROTOCOL-1 READY is REFUSED (no downgrade to the retired bootstrap)", captured.windowPosts.length === 0);

    // (4) A well-formed READY -> ONE CONTEXT message to the EXACT Cinatra origin
    //     (never "*"), echoing the nonce, seq 0, carrying PUBLIC SELECTORS and NO
    //     credential field.
    const nonce = "nonce0123456789abcdef012";
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: readyMsg(nonce) });
    await flush(30);
    const posts = captured.windowPosts;
    const post = posts[0];
    const cmsg = post && post.msg;
    const envelopeOk = posts.length === 1 && !!cmsg &&
      cmsg.type === "cinatra.embed.context" &&
      cmsg.protocolVersion === 2 &&
      post.targetOrigin === INSTANCE_ORIGIN && post.targetOrigin !== "*" &&
      ID_PATTERN.test(cmsg.correlationId) &&
      cmsg.nonceEcho === nonce &&
      cmsg.seq === 0;
    const selectorsOk = !!cmsg &&
      cmsg.site && cmsg.site.siteId === "site_123" &&
      cmsg.session && cmsg.session.assistant === "wordpress" && ID_PATTERN.test(cmsg.session.threadId) &&
      cmsg.cms && cmsg.cms.instanceId === "i1" && cmsg.cms.resourceId === "5" &&
      cmsg.cms.resourceType === "post" && cmsg.cms.status === "draft";
    check("bridge: READY -> ONE CONTEXT to the exact origin (nonce echo, seq 0, protocol 2)", envelopeOk);
    check("bridge: the CONTEXT carries the public selectors (site, session, cms)", selectorsOk);

    // (5) THE ABSENCE PROOF. The message that used to carry `auth.citToken` +
    //     `auth.cwuToken` carries no credential field at all — asserted on the
    //     WHOLE serialized envelope, so a credential smuggled under any key name
    //     or nesting fails here too.
    const serialized = JSON.stringify(cmsg || {});
    check(
      "bridge: the CONTEXT carries NO credential field (no auth block, no cit_/cwu_/cnx_ anywhere)",
      !!cmsg && cmsg.auth === undefined &&
        serialized.indexOf("citToken") === -1 && serialized.indexOf("cwuToken") === -1 &&
        !/cwu_|cit_|cnx_/i.test(serialized),
    );
    // Nothing about the CMS page's own fields may be token-shaped either — the
    // only keys present are the closed protocol-2 selector set.
    const topKeys = Object.keys(cmsg || {}).sort().join(",");
    check(
      "bridge: the CONTEXT top-level key set is exactly the protocol-2 envelope",
      topKeys === "cms,correlationId,nonceEcho,protocolVersion,seq,session,site,type",
    );

    const correlationId = cmsg && cmsg.correlationId;

    // (6) A REPLAYED READY — the same nonce, the one already answered — is
    //     IGNORED. This is the property the single-context latch was really
    //     protecting, and the one an attacker could try. (Its counterpart, a
    //     READY with a NEW nonce, is the frame's document having been REPLACED;
    //     that is served a fresh context, and it is asserted at (12) below rather
    //     than here so the drive keeps the correlationId it is binding uplinks to.)
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: readyMsg(nonce) });
    await flush();
    check("bridge: a REPLAYED READY (same nonce) is ignored (no second context)", captured.windowPosts.length === 1);

    // (7) resize: an in-range height ABOVE the panel cap is CLAMPED (not trusted);
    //     a height OVER the schema max is REJECTED. maxPanelHeight() ==
    //     innerHeight(800) - 48 == 752; RESIZE_MAX_HEIGHT == 20000.
    const cwWidget = captured.byClass["cw-widget"];
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.resize", protocolVersion: 2, correlationId, seq: 1, height: 5000 } });
    await flush();
    const clampedH = cwWidget && parseInt(String(cwWidget.style.height || "0"), 10);
    check("bridge: in-range resize height above the cap is CLAMPED (exactly 752px)", clampedH === 752);
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.resize", protocolVersion: 2, correlationId, seq: 2, height: 999999 } });
    await flush();
    const afterOverMax = cwWidget && parseInt(String(cwWidget.style.height || "0"), 10);
    check("bridge: over-schema-max resize height (>20000) is REJECTED (height unchanged)", afterOverMax === clampedH);
    // The panel FLOOR: a reported height below it is RAISED to the floor, never
    //     honoured below it. MIN_PANEL_HEIGHT == 460, the height the panel opens
    //     at; 100 and the 55px around the frame are far below it.
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.resize", protocolVersion: 2, correlationId, seq: 3, height: 100 } });
    await flush();
    const flooredH = cwWidget && parseInt(String(cwWidget.style.height || "0"), 10);
    check("bridge: a resize height below the panel floor is RAISED to the floor (exactly 460px)", flooredH === 460);

    // (8) apply_intent (untrusted selector) -> ONE in-place draft refresh via the
    //     WP data layer; a DUPLICATE id is deduped (LRU); a WRONG correlationId is
    //     ignored; and NO content-egress fetch is made.
    const fetchCountBeforeApply = fetched.length;
    const applyMsg = (seq, id) => ({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.apply_intent", protocolVersion: 2, correlationId, seq, viewType: "content_change_proposal", proposalId: id } });
    deliverToWindow(applyMsg(3, "prop-A"));
    await flush();
    deliverToWindow(applyMsg(4, "prop-A"));      // duplicate id -> LRU dedup
    await flush();
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.apply_intent", protocolVersion: 2, correlationId: "WRONGcorrelationId012345", seq: 5, viewType: "content_change_proposal", proposalId: "prop-B" } });
    await flush();
    const oneRefresh = captured.invalidations.length === 1 &&
      captured.invalidations[0].sel === "getEntityRecord";
    check("bridge: apply_intent -> ONE in-place draft refresh (dup id + wrong correlationId ignored)", oneRefresh);
    check("bridge: apply_intent does NOT egress (no fetch on apply — #1214)", fetched.length === fetchCountBeforeApply);

    // (9) a DIFFERENT proposal id refreshes again (proves it was dedup, not a
    //     one-shot latch).
    deliverToWindow(applyMsg(6, "prop-C"));
    await flush();
    check("bridge: a new proposal id refreshes again (dedup, not a one-shot latch)", captured.invalidations.length === 2);

    // (10) presence-XOR: an apply carrying BOTH selector keys (one empty) is
    //      REJECTED (matches the core presence-XOR schema), so no refresh fires.
    const beforeBoth = captured.invalidations.length;
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.apply_intent", protocolVersion: 2, correlationId, seq: 7, viewType: "content_change_proposal", proposalId: "", changeSetId: "cs-1" } });
    await flush();
    check("bridge: apply carrying BOTH selector keys is rejected (presence-XOR, no refresh)", captured.invalidations.length === beforeBoth);

    // (11) The whole drive stayed offline and popup-free.
    check("bridge: the whole drive issued NO network request and opened NO window", fetched.length === 0 && env.openedWindows.length === 0);

    // (12) DOCUMENT REPLACEMENT. The frame reloads — at protocol 2 a reload runs
    //      the sign-in ceremony again — and the replacement document announces
    //      itself with a FRESH nonce. It must be served, with a FRESH
    //      correlationId, or the widget would sit at "waiting for the host"
    //      forever and the previous entangled port would leak. Re-serving is safe
    //      in a way re-bootstrapping never was: the message carries no credential,
    //      and the frame burns its own single-use nonce gate at the far end.
    //      Deliberately LAST in this block: it retires the epoch the uplink
    //      assertions above are bound to.
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: readyMsg("reloadNonce0123456789abc") });
    await flush(30);
    const replacement = captured.windowPosts[1];
    check(
      "bridge: a READY with a NEW nonce (the frame's document was replaced) is served a FRESH context",
      captured.windowPosts.length === 2 && !!replacement &&
        replacement.msg.nonceEcho === "reloadNonce0123456789abc" &&
        replacement.msg.seq === 0 &&
        replacement.msg.correlationId !== correlationId &&
        replacement.targetOrigin === INSTANCE_ORIGIN &&
        !/cwu_|cit_|cnx_/i.test(JSON.stringify(replacement.msg)),
    );
  }

  // -------------------------------------------------------------------------
  // THE CONVERSATION SURVIVES A RELOAD (cinatra#2683, epic #2564 S8f).
  //
  // The CONTEXT used to say `threadId: correlationId`, so every page load asked
  // the instance to resume a thread that had never existed: the widget's history
  // ended at every reload, and the instance's restore path could never be
  // exercised. The thread id is now remembered per (site, user) — while the
  // correlationId stays what it always was, a per-document security nonce.
  //
  // Two pages, ONE store: the second boot is a reload of the first.
  // -------------------------------------------------------------------------
  {
    const store = makeStorageStub();
    const first = await bootOpenedBridge(undefined, { localStorage: store });
    first.deliverToWindow({ origin: INSTANCE_ORIGIN, source: first.frameWin, data: readyMsg("threadNonce01234567890a") });
    await flush(30);
    const firstMsg = first.captured.windowPosts[0] && first.captured.windowPosts[0].msg;

    const firstStoredAt = JSON.parse(store.getItem([...store._map.keys()][0])).at;
    const second = await bootOpenedBridge(undefined, { localStorage: store });
    second.deliverToWindow({ origin: INSTANCE_ORIGIN, source: second.frameWin, data: readyMsg("threadNonce01234567890b") });
    await flush(30);
    const secondMsg = second.captured.windowPosts[0] && second.captured.windowPosts[0].msg;

    check(
      "reload -> the CONTEXT resumes the SAME thread (history survives the page load)",
      !!firstMsg && !!secondMsg &&
        ID_PATTERN.test(firstMsg.session.threadId) &&
        secondMsg.session.threadId === firstMsg.session.threadId,
    );
    // The two ids are now DIFFERENT THINGS, which is the point: the thread id is
    // remembered, the correlationId is a per-document nonce. (Its per-document
    // freshness is asserted at (12) above, inside one boot — this harness's
    // deterministic RNG restarts with each boot, so two boots cannot show it.)
    check(
      "reload -> the correlationId is NOT the remembered id (a nonce, not a thread)",
      !!firstMsg && !!secondMsg &&
        secondMsg.correlationId !== secondMsg.session.threadId &&
        firstMsg.correlationId !== firstMsg.session.threadId,
    );
    check(
      "the ONE stored entry is a thread id and a timestamp — nothing else, and no credential",
      store._map.size === 1 &&
        (() => {
          const [key, raw] = [...store._map.entries()][0];
          const entry = JSON.parse(raw);
          return key.indexOf("cinatra.widget.thread.v1|") === 0 &&
            key.slice(-2) === "|7" &&                        // keyed by the CMS user
            Object.keys(entry).sort().join(",") === "at,id" &&
            entry.id === firstMsg.session.threadId &&
            !/cwu_|cit_|cnx_/i.test(raw);
        })(),
    );

    // A DIFFERENT CMS USER on the same browser profile gets a DIFFERENT thread —
    // resuming the first person's conversation as the second is refused by the
    // instance on every turn, which is a widget that simply does not work.
    // USE DOES NOT RESTART THE CLOCK — the stored timestamp is the conversation's
    // START, and the boot above resumed the thread without rewriting the entry.
    check(
      "resuming a remembered thread does NOT refresh its timestamp",
      JSON.parse(store.getItem([...store._map.keys()][0])).at === firstStoredAt,
    );

    // Seeded with a distinct id so the answer cannot be "the same id by accident":
    // the harness's RNG is deterministic, so a fresh mint would look identical.
    const SEVENS_THREAD = "SEVENSownTHREADid01234";
    store.setItem([...store._map.keys()][0], JSON.stringify({ id: SEVENS_THREAD, at: Date.now() }));
    const other = await bootOpenedBridge(undefined, { localStorage: store, userSettings: { uid: "9" } });
    other.deliverToWindow({ origin: INSTANCE_ORIGIN, source: other.frameWin, data: readyMsg("threadNonce01234567890c") });
    await flush(30);
    const otherMsg = other.captured.windowPosts[0] && other.captured.windowPosts[0].msg;
    const keys = [...store._map.keys()];
    check(
      "a DIFFERENT CMS user on the same profile does NOT resume the first person's thread",
      !!otherMsg && otherMsg.session.threadId !== SEVENS_THREAD &&
        keys.length === 2 && keys[0] !== keys[1] &&
        keys.some((k) => k.slice(-2) === "|7") && keys.some((k) => k.slice(-2) === "|9"),
    );

    // NO USER, NO PERSISTENCE. A host that cannot say who is looking gets the
    // pre-S8f behaviour — a fresh thread per bootstrap — rather than a bucket
    // shared by everyone at that browser.
    const anonStore = makeStorageStub();
    const anonA = await bootOpenedBridge(undefined, { localStorage: anonStore, userSettings: undefined });
    anonA.deliverToWindow({ origin: INSTANCE_ORIGIN, source: anonA.frameWin, data: readyMsg("anonNonce01234567890abc") });
    await flush(30);
    const anonB = await bootOpenedBridge(undefined, { localStorage: anonStore, userSettings: undefined });
    anonB.deliverToWindow({ origin: INSTANCE_ORIGIN, source: anonB.frameWin, data: readyMsg("anonNonce01234567890abd") });
    await flush(30);
    const aMsg = anonA.captured.windowPosts[0] && anonA.captured.windowPosts[0].msg;
    const bMsg = anonB.captured.windowPosts[0] && anonB.captured.windowPosts[0].msg;
    check(
      "no CMS user -> NOTHING is stored (each bootstrap keeps its own thread, as before S8f)",
      !!aMsg && !!bMsg && anonStore._map.size === 0 &&
        ID_PATTERN.test(aMsg.session.threadId) && ID_PATTERN.test(bMsg.session.threadId),
    );

    // STORAGE THAT REFUSES (a private window, disabled storage) must not take the
    // widget down: the ACCESS itself throws, not just the call.
    const hostileWindow = {};
    Object.defineProperty(hostileWindow, "localStorage", {
      get() { throw new Error("storage is disabled"); },
      enumerable: true,
      configurable: true,
    });
    const hostile = await bootOpenedBridge(undefined, hostileWindow);
    hostile.deliverToWindow({ origin: INSTANCE_ORIGIN, source: hostile.frameWin, data: readyMsg("hostileNonce0123456789a") });
    await flush(30);
    const hMsg = hostile.captured.windowPosts[0] && hostile.captured.windowPosts[0].msg;
    check(
      "storage that THROWS on access -> the CONTEXT is still sent, with a freshly minted thread",
      !!hMsg && ID_PATTERN.test(hMsg.session.threadId),
    );

    // AN EXPIRED entry is not resumed: the clock runs from when the conversation
    // STARTED, so an entry that cannot be used (a thread this reader does not own)
    // ages out instead of following the machine forever. A FUTURE-DATED one is
    // refused for the same reason — it would outlive every bound.
    const agedStore = makeStorageStub();
    const agedSeed = await bootOpenedBridge(undefined, { localStorage: agedStore });
    agedSeed.deliverToWindow({ origin: INSTANCE_ORIGIN, source: agedSeed.frameWin, data: readyMsg("agedSeedNonce0123456789") });
    await flush(30);
    const agedKey = [...agedStore._map.keys()][0];
    // A DISTINCT id, so "was it resumed?" is answerable — this harness's RNG is
    // deterministic per boot, so a fresh mint would look identical to the seed.
    const agedId = "AGEDthreadIDseed012345";
    const EIGHT_DAYS = 8 * 24 * 60 * 60 * 1000;
    agedStore.setItem(agedKey, JSON.stringify({ id: agedId, at: Date.now() - EIGHT_DAYS }));
    const aged = await bootOpenedBridge(undefined, { localStorage: agedStore });
    aged.deliverToWindow({ origin: INSTANCE_ORIGIN, source: aged.frameWin, data: readyMsg("agedNonce01234567890abc") });
    await flush(30);
    const agedMsg = aged.captured.windowPosts[0] && aged.captured.windowPosts[0].msg;
    check(
      "an entry older than the bound is NOT resumed (it ages out from when it started)",
      !!agedMsg && agedMsg.session.threadId !== agedId && ID_PATTERN.test(agedMsg.session.threadId),
    );
    agedStore.setItem(agedKey, JSON.stringify({ id: agedId, at: Date.now() + EIGHT_DAYS }));
    const future = await bootOpenedBridge(undefined, { localStorage: agedStore });
    future.deliverToWindow({ origin: INSTANCE_ORIGIN, source: future.frameWin, data: readyMsg("futureNonce0123456789ab") });
    await flush(30);
    const futureMsg = future.captured.windowPosts[0] && future.captured.windowPosts[0].msg;
    check(
      "a FUTURE-dated entry is refused rather than trusted",
      !!futureMsg && futureMsg.session.threadId !== agedId,
    );

    // ANONYMOUS IS NOT A PERSON. Both CMSes spell it uid 0, and one bucket shared
    // by every signed-out visitor is the thing keying by user exists to prevent.
    const zeroStore = makeStorageStub();
    const zero = await bootOpenedBridge(undefined, { localStorage: zeroStore, userSettings: { uid: "0" } });
    zero.deliverToWindow({ origin: INSTANCE_ORIGIN, source: zero.frameWin, data: readyMsg("zeroNonce01234567890abc") });
    await flush(30);
    const zeroMsg = zero.captured.windowPosts[0] && zero.captured.windowPosts[0].msg;
    check(
      "uid 0 (anonymous) gets NO persistence",
      !!zeroMsg && zeroStore._map.size === 0 && ID_PATTERN.test(zeroMsg.session.threadId),
    );

    // A CORRUPT / HAND-EDITED entry mints a fresh thread rather than posting a
    // value the frame's strict schema would reject (which takes the session down).
    const corruptStore = makeStorageStub();
    const corrupt = await bootOpenedBridge(undefined, { localStorage: corruptStore });
    corrupt.deliverToWindow({ origin: INSTANCE_ORIGIN, source: corrupt.frameWin, data: readyMsg("corruptSeedNonce0123456") });
    await flush(30);
    const seededKey = [...corruptStore._map.keys()][0];
    corruptStore.setItem(seededKey, JSON.stringify({ id: "!! not an id !!", at: Date.now() }));
    const afterCorrupt = await bootOpenedBridge(undefined, { localStorage: corruptStore });
    afterCorrupt.deliverToWindow({ origin: INSTANCE_ORIGIN, source: afterCorrupt.frameWin, data: readyMsg("corruptNonce01234567890") });
    await flush(30);
    const cMsg = afterCorrupt.captured.windowPosts[0] && afterCorrupt.captured.windowPosts[0].msg;
    check(
      "a corrupt stored entry is IGNORED and replaced by a freshly minted thread",
      !!cMsg && ID_PATTERN.test(cMsg.session.threadId) &&
        JSON.parse(corruptStore.getItem(seededKey)).id === cMsg.session.threadId,
    );
  }

  // -------------------------------------------------------------------------
  // NO SITE HANDLE CONFIGURED. `site.siteId` is an OPTIONAL disambiguator (a site
  // connected before the handle was persisted has none), so the message is sent
  // WITHOUT the block rather than with an empty one — an empty string would fail
  // the frame's strict schema and take the whole session down over a field the
  // frame does not need.
  // -------------------------------------------------------------------------
  {
    const { captured, frameWin, deliverToWindow } = await bootOpenedBridge({ siteId: "" });
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: readyMsg("noSiteNonce0123456789ab") });
    await flush(30);
    const cmsg = captured.windowPosts[0] && captured.windowPosts[0].msg;
    check(
      "no site handle -> the CONTEXT omits `site` entirely (never an empty siteId)",
      !!cmsg && cmsg.site === undefined && cmsg.cms.instanceId === "i1",
    );
  }

  // -------------------------------------------------------------------------
  // NO INSTANCE ID CONFIGURED. `cms.instanceId` is REQUIRED and non-empty in the
  // protocol-2 schema and must agree with the frame's `?instanceId`. With none
  // configured the frame is not mounted at all: framing a surface that would
  // reject its own context is worse than not framing it, and the launcher chrome
  // still tells the site owner the plugin is there. Repeated opens do not repeat
  // the attempt.
  // -------------------------------------------------------------------------
  {
    const { captured, env, iframe } = await bootOpenedBridge({ instanceId: "" });
    const circle = captured.byClass["cw-circle"];
    for (let i = 0; i < 4; i++) {
      for (const h of (circle ? circle._clickHandlers : [])) { try { h({}); } catch (_) {} }
      await flush();
    }
    check(
      "no instance id -> the frame is NOT mounted and NOTHING is posted, across repeated opens",
      !iframe && !captured.iframeEl && captured.windowPosts.length === 0 && env.messageListeners.length === 0,
    );
  }

  // -------------------------------------------------------------------------
  // THE INBOUND CREDENTIAL GUARD (codex round 0, finding 2). The frame is the one
  // party that HOLDS a bearer, so an uplink is a place a frame bug could put one
  // — and `a11y.liveRegion` is written straight into the admin page's live
  // region. An inbound envelope carrying a credential shape is dropped whole, on
  // BOTH transports, before any field of it is read.
  // -------------------------------------------------------------------------
  {
    const { captured, frameWin, deliverToWindow } = await bootOpenedBridge();
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: readyMsg("inboundNonce012345678ab") });
    await flush(30);
    const correlationId = captured.windowPosts[0].msg.correlationId;
    const a11yEl = captured.byClass["cw-a11y-live"];

    // A clean a11y uplink IS mirrored — the positive control for the two drops
    // below, so "nothing happened" cannot be mistaken for a broken path.
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.a11y", protocolVersion: 2, correlationId, seq: 1, liveRegion: "The assistant is thinking.", politeness: "polite" } });
    await flush();
    check("inbound: a clean a11y uplink IS mirrored into the live region (positive control)",
      a11yEl && a11yEl.textContent === "The assistant is thinking.");

    // A bearer in the live-region string is DROPPED — the DOM keeps the previous
    // text, so the credential never lands on the CMS page.
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.a11y", protocolVersion: 2, correlationId, seq: 2, liveRegion: "Sign-in failed for cwu_abcdef — retry", politeness: "polite" } });
    await flush();
    check("inbound: an a11y uplink carrying a bearer is DROPPED (nothing reaches the CMS DOM)",
      a11yEl && a11yEl.textContent === "The assistant is thinking." &&
        String(a11yEl.textContent).indexOf("cwu_") === -1);

    // Nested and key-side too, and a lookalike still passes.
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.a11y", protocolVersion: 2, correlationId, seq: 3, liveRegion: "Citation added.", politeness: "polite", } });
    await flush();
    check("inbound: a lookalike (`Citation added.`) is NOT dropped",
      a11yEl && a11yEl.textContent === "Citation added.");
  }
  {
    // The same guard on the PORT transport, where uplinks skip the origin recheck.
    const { captured, frameWin, deliverToWindow } = await bootOpenedBridge();
    const port = makePortStub();
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: readyMsg("portGuardNonce01234567"), ports: [port] });
    await flush(30);
    const correlationId = port.posts[0].correlationId;
    const cwWidget = captured.byClass["cw-widget"];
    port._fromIframe({ type: "cinatra.embed.resize", protocolVersion: 2, correlationId, seq: 1, height: 5000 });
    await flush();
    const clean = cwWidget && parseInt(String(cwWidget.style.height || "0"), 10);
    // A poisoned uplink on the port must change nothing — including the seq gate,
    // which never sees it.
    port._fromIframe({ type: "cinatra.embed.resize", protocolVersion: 2, correlationId, seq: 2, height: 300, note: "cit_leaked" });
    await flush();
    const after = cwWidget && parseInt(String(cwWidget.style.height || "0"), 10);
    check("inbound: a PORT uplink carrying a bearer is DROPPED (the clean one before it still applied)",
      clean === 752 && after === 752);
  }

  // -------------------------------------------------------------------------
  // PROTOCOL-2 SELECTOR BOUNDS (codex round 0, finding 4). The frame's schema is
  // strict, so one over-long optional field would reject the whole message and
  // strand the session in "waiting for host". An out-of-bounds OPTIONAL selector
  // is omitted; an out-of-bounds REQUIRED instance id means no frame at all.
  // -------------------------------------------------------------------------
  {
    // An over-long OPTIONAL selector in every optional slot at once: the site
    // handle, the post type (max 200) and the post status (max 64). All three are
    // dropped and the message still goes, carrying the selectors that are valid.
    const drive2 = await bootOpenedBridge(
      { siteId: "s".repeat(201) },
      { typenow: "t".repeat(201) },
    );
    // EVERY optional slot at once, resourceId included — a bound that no test
    // poisons is a bound that can be deleted without turning anything red.
    drive2.env.sandbox.window.wp.data.select = (store) => {
      if (store === "core") return { canUser: () => true };
      if (store === "core/editor") {
        return {
          getCurrentPostId: () => "r".repeat(201),      // cms.resourceId max 200
          getEditedPostAttribute: () => "s".repeat(65), // cms.status max 64
        };
      }
      return {};
    };
    drive2.deliverToWindow({ origin: INSTANCE_ORIGIN, source: drive2.frameWin, data: readyMsg("boundsNonce0123456789a") });
    await flush(30);
    const msg = drive2.captured.windowPosts[0] && drive2.captured.windowPosts[0].msg;
    check(
      "bounds: every over-long OPTIONAL selector is OMITTED, and the message still sends",
      !!msg && msg.site === undefined && msg.cms.resourceId === undefined &&
        msg.cms.resourceType === undefined && msg.cms.status === undefined &&
        msg.cms.instanceId === "i1",
    );
    // Omitted, never truncated: a truncated id is a different id.
    check(
      "bounds: nothing is truncated into a different selector value",
      !!msg && !/tttttttttt|rrrrrrrrrr|ssssssssss/.test(JSON.stringify(msg)),
    );
    // And each bound is exact rather than approximate: a value AT the bound still
    // travels, so the check is a bound and not a blanket refusal of long values.
    const drive2b = await bootOpenedBridge({ siteId: "s".repeat(200) }, { typenow: "t".repeat(200) });
    drive2b.env.sandbox.window.wp.data.select = (store) => {
      if (store === "core") return { canUser: () => true };
      if (store === "core/editor") {
        return { getCurrentPostId: () => "r".repeat(200), getEditedPostAttribute: () => "s".repeat(64) };
      }
      return {};
    };
    drive2b.deliverToWindow({ origin: INSTANCE_ORIGIN, source: drive2b.frameWin, data: readyMsg("atBoundNonce012345678a") });
    await flush(30);
    const atBound = drive2b.captured.windowPosts[0] && drive2b.captured.windowPosts[0].msg;
    check(
      "bounds: a selector EXACTLY at its bound still travels (a bound, not a blanket refusal)",
      !!atBound && atBound.site.siteId.length === 200 &&
        atBound.cms.resourceId.length === 200 && atBound.cms.resourceType.length === 200 &&
        atBound.cms.status.length === 64,
    );
  }
  {
    const drive3 = await bootOpenedBridge({ instanceId: "i".repeat(201) });
    check("bounds: an over-long instance id means NO frame at all (nothing to strand)",
      !drive3.iframe && drive3.captured.windowPosts.length === 0);
  }

  // -------------------------------------------------------------------------
  // §12b PORT-BOUND TRANSPORT. When the iframe transfers a MessageChannel endpoint
  // on READY (event.ports[0]), the parent RETAINS it and sends the CONTEXT message
  // over THAT PORT — never a window post. Steady-state uplinks then ride the same
  // port; a window-delivered uplink is IGNORED (the transport cannot be
  // split/downgraded).
  // -------------------------------------------------------------------------
  {
    const { captured, frameWin, deliverToWindow } = await bootOpenedBridge();
    const nonce = "portNonce0123456789abcd";
    const port = makePortStub();
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: readyMsg(nonce), ports: [port] });
    await flush(30);

    // (1) The context rode the PORT (no targetOrigin), NOT the window.
    const cmsg = port.posts[0];
    const portContextOk =
      port.posts.length === 1 &&
      captured.windowPosts.length === 0 &&
      !!cmsg &&
      cmsg.type === "cinatra.embed.context" &&
      cmsg.protocolVersion === 2 &&
      ID_PATTERN.test(cmsg.correlationId) &&
      cmsg.nonceEcho === nonce &&
      cmsg.seq === 0 &&
      cmsg.auth === undefined &&
      !/cwu_|cit_|cnx_/i.test(JSON.stringify(cmsg)) &&
      cmsg.session && cmsg.session.assistant === "wordpress";
    check("§12b: transferred port -> CONTEXT rides the PORT, credential-free, NO window post", portContextOk);

    const correlationId = cmsg && cmsg.correlationId;
    const cwWidget = captured.byClass["cw-widget"];

    // (2) A PORT-delivered uplink (resize) is handled -> the panel is clamped.
    port._fromIframe({ type: "cinatra.embed.resize", protocolVersion: 2, correlationId, seq: 1, height: 5000 });
    await flush();
    const clampedH = cwWidget && parseInt(String(cwWidget.style.height || "0"), 10);
    check("§12b: a PORT-delivered uplink is handled (resize clamped to 752px)", clampedH === 752);

    // (3) A WINDOW-delivered uplink in PORT mode is IGNORED (no transport split):
    //     height 100 would clamp to MIN_PANEL_HEIGHT (460) if wrongly processed;
    //     it stays 752 because the window path is inert once a port is bound.
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.resize", protocolVersion: 2, correlationId, seq: 2, height: 100 } });
    await flush();
    const afterWindowUplink = cwWidget && parseInt(String(cwWidget.style.height || "0"), 10);
    check("§12b: a WINDOW-delivered uplink in PORT mode is IGNORED (height unchanged)", afterWindowUplink === 752);

    // (4) A REPLAYED READY (same nonce, even with a fresh port) is IGNORED on the
    //     port transport too: the replay can neither draw a second context nor
    //     MOVE the established channel to a port it supplied.
    const replayPort = makePortStub();
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: readyMsg(nonce), ports: [replayPort] });
    await flush();
    check(
      "§12b: a REPLAYED READY-with-port is ignored (channel stays where it was)",
      port.posts.length === 1 && replayPort.posts.length === 0 &&
        port.closed === false && captured.windowPosts.length === 0,
    );

    // (5) A READY transferring MORE than one port is refused outright — the
    //     protocol transfers exactly one, so this is not a frame speaking it and
    //     reducing it to "the first port" would be a guess — and the refusal costs
    //     the established session NOTHING (the epoch reset runs only after every
    //     validation, so a rejected message is never a denial of service).
    const extraA = makePortStub();
    const extraB = makePortStub();
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: readyMsg("multiPortNonce0123456789"), ports: [extraA, extraB] });
    await flush();
    check(
      "§12b: a READY transferring MORE than one port is refused, and does NOT tear down the session",
      extraA.posts.length === 0 && extraB.posts.length === 0 &&
        port.closed === false && captured.windowPosts.length === 0,
    );

    // (6) DOCUMENT REPLACEMENT on the port transport: the replacement document's
    //     READY (new nonce, its own fresh channel) is served on the NEW port, and
    //     the previous entangled port is CLOSED rather than left dangling with a
    //     live listener.
    const replacementPort = makePortStub();
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: readyMsg("portReloadNonce012345678"), ports: [replacementPort] });
    await flush(30);
    check(
      "§12b: a replacement document is served on its OWN port and the previous port is CLOSED",
      replacementPort.posts.length === 1 &&
        replacementPort.posts[0].nonceEcho === "portReloadNonce012345678" &&
        replacementPort.posts[0].correlationId !== correlationId &&
        port.closed === true && port.posts.length === 1 &&
        captured.windowPosts.length === 0,
    );
  }

  // -------------------------------------------------------------------------
  // THE OPEN PANEL TAKES THE PLACE OF THE ROUND BUTTON. While the panel is open
  // the button has display: none. The close control brings it back, and only then
  // calls focus() on it: a hidden element cannot take the focus. The stubs have
  // no layout, so the place and the limits of the panel are read from its rule.
  // -------------------------------------------------------------------------
  {
    const captured = newCaptured();
    const env = makeEnv(() => Promise.resolve({ ok: true, status: 200 }), undefined, captured);
    vm.runInNewContext(WIDGET_SRC, env.sandbox, { filename: "cinatra-widget.js" });
    await flush();
    const circle = captured.byClass["cw-circle"];
    const cwWidget = captured.byClass["cw-widget"];
    const closeBtn = captured.byClass["cw-close"];
    // `detail` is 1 for a click with the mouse and 0 for a click that a key makes.
    const press = (el, detail = 1) => { for (const h of el._clickHandlers) h({ detail, stopPropagation() {} }); };
    const onDocument = (type, ev) => { for (const h of captured.documentHandlers[type] || []) h(ev); };
    const shown = (el) => el.style.display !== "none";

    check("swap: closed, the round button shows and the panel does not", shown(circle) && !shown(cwWidget));

    press(circle);
    check("swap: open, the panel shows and the round button is not displayed", shown(cwWidget) && !shown(circle));
    check("swap: on opening the script calls focus() on the close control, which is displayed by then",
      captured.focused.length === 1 && captured.focused[0].el === closeBtn && captured.focused[0].shown);

    press(closeBtn);
    check("swap: the close control brings the round button back", shown(circle) && !shown(cwWidget));
    check("swap: on closing the script calls focus() on the round button, which is displayed again by then",
      captured.focused.length === 2 && captured.focused[1].el === circle && captured.focused[1].shown);

    press(circle, 0);
    press(closeBtn, 0);
    check("swap: focus() is handed focusVisible false after a click of a mouse and true after a click of a key",
      captured.focused.map((f) => f.ring).join() === "false,false,true,true");

    // A click on the page closes the panel too.
    press(circle);
    const focusedBefore = captured.focused.length;
    onDocument("click", { composedPath: () => [env.sandbox.document.body] });
    check("swap: a click on the page closes the panel, shows the round button and calls no focus()",
      shown(circle) && !shown(cwWidget) && captured.focused.length === focusedBefore);

    // The style sheet holds the place of a button that nobody dragged.
    const onResize = () => { for (const h of captured.resizeHandlers) h({}); };
    onResize();
    check("swap: a resize of the browser window sets no inline place on a button that nobody dragged",
      captured.resizeHandlers.length === 1 && circle.style.left === undefined && circle.style.top === undefined);

    // The frame asks to open the panel. The round button goes away, so a focus on
    // it has to move to the close control.
    const frameWin = captured.iframeEl.contentWindow;
    const fromFrame = (data) => {
      for (const l of env.messageListeners) l({ origin: INSTANCE_ORIGIN, source: frameWin, data: { protocolVersion: 2, ...data } });
    };
    fromFrame({ type: "cinatra.embed.ready", nonce: "swapNonce0123456789abcd", seq: 0 });
    const correlationId = captured.windowPosts[0].msg.correlationId;
    const askToOpen = (seq, active) => {
      const before = captured.focused.length;
      env.rootEl.shadowRoot.activeElement = active;
      fromFrame({ type: "cinatra.embed.focus", correlationId, seq, focus: true });
      const moved = captured.focused.slice(before);
      const opened = shown(cwWidget) && !shown(circle);
      press(closeBtn);
      return { opened, moved };
    };
    const fromButton = askToOpen(1, circle);
    check("swap: the frame opens the panel while the round button has the focus: the script calls focus() on the close control",
      fromButton.opened && fromButton.moved.length === 1 && fromButton.moved[0].el === closeBtn && fromButton.moved[0].shown);
    const fromPage = askToOpen(2, null);
    check("swap: the frame opens the panel while no element of the widget has the focus: the script calls no focus()",
      fromPage.opened && fromPage.moved.length === 0);

    // A dragged button.
    for (const h of circle._mousedownHandlers) h({ clientX: 10, clientY: 10, preventDefault() {} });
    onDocument("mousemove", { clientX: 210, clientY: 110 });
    onDocument("mouseup", {});
    press(circle); // the click that ends the drag on the button: it does not open the panel
    const closedAfterDrag = shown(circle) && !shown(cwWidget);
    press(circle);
    const panelMoved = ["left", "top", "right", "bottom"].some((side) => cwWidget.style[side]);
    const hiddenAfterDrag = shown(cwWidget) && !shown(circle);
    press(closeBtn);
    check("swap: a dragged button sets no inline place on the panel, and keeps its own inline place (200px, 100px) when it comes back",
      closedAfterDrag && hiddenAfterDrag && !panelMoved && shown(circle) &&
        circle.style.left === "200px" && circle.style.top === "100px");

    // The browser window becomes smaller than the place of the dragged button.
    env.sandbox.window.innerWidth = 150;
    env.sandbox.window.innerHeight = 120;
    onResize();
    check("swap: in a browser window of 150 by 120px a dragged button of 60px gets the place 90px, 60px",
      circle.style.left === "90px" && circle.style.top === "60px");

    // The place and the limits, read from the text of the rule.
    const css = String(env.rootEl.shadowRoot.children[0].textContent);
    const panelRule = (css.match(/\n\.cw-widget \{([^}]*)\}/) || ["", ""])[1];
    check("swap: the rule of the panel names bottom: 24px and right: 24px",
      /position: fixed; bottom: 24px; right: 24px;/.test(panelRule));
    check("swap: the rule of the panel names its two limits, the window less 48px",
      /max-width: calc\(100vw - 48px\);/.test(panelRule) && /max-height: min\(100% - 48px, 100vh - 48px\);/.test(panelRule));
  }

  // -------------------------------------------------------------------------
  // THE NAME OF THE ROUND BUTTON (aria-label) is the name of the fallback button,
  // which the CMS prints on the same page.
  // -------------------------------------------------------------------------
  {
    const nameOfButton = async (fallbackBtn) => {
      const captured = newCaptured();
      const env = makeEnv(() => Promise.resolve({ ok: true, status: 200 }), undefined, captured);
      const doc = env.sandbox.document;
      const byId = doc.getElementById;
      doc.getElementById = (id) => (id === "cw-fallback-btn" ? fallbackBtn : byId(id));
      vm.runInNewContext(WIDGET_SRC, env.sandbox, { filename: "cinatra-widget.js" });
      await flush();
      return captured.byClass["cw-circle"].attributes["aria-label"];
    };
    check("name: the round button takes the aria-label of the fallback button",
      (await nameOfButton({ getAttribute: (k) => (k === "aria-label" ? "Cinatra KI-Assistent" : null) })) === "Cinatra KI-Assistent");
    check("name: without the fallback button the aria-label is \"Cinatra AI Assistant\"",
      (await nameOfButton(null)) === "Cinatra AI Assistant");
  }

  // -------------------------------------------------------------------------
  // A GROUND AND THE SIGN ON IT. The theme of this check has a hover pair of its own: a
  // dark ground with a white ink in light, a light ground with a black ink in dark. It
  // comes from an older instance (eight of the eleven required colours) and from one that
  // also sends the header hover. The check reads the first `background-color` and `color`
  // of each listed selector in both style sheets, resolves var() and color-mix() of greys
  // itself, and compares the colours. Nothing is drawn.
  // -------------------------------------------------------------------------
  {
    const captured = newCaptured();
    const env = makeEnv(() => Promise.resolve({ ok: true, status: 200 }), undefined, captured);
    vm.runInNewContext(WIDGET_SRC, env.sandbox, { filename: "cinatra-widget.js" });
    await flush();
    const split = (css) => ("\n" + css).split("@media (prefers-color-scheme: dark)");
    const [chrome, chromeDark] = split(String(env.rootEl.shadowRoot.children[0].textContent));
    const [fallback, fallbackDark] = split(FALLBACK_CSS);
    const declared = (css, selector, prop) => {
      const at = css.search(new RegExp("\\n\\s*" + selector.replace(/[.#]/g, "\\$&") + " \\{"));
      const body = at < 0 ? "" : css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
      return (body.split(";").map((d) => d.trim()).find((d) => d.startsWith(prop + ": ")) || "").slice(prop.length + 2);
    };
    // The luminance of a colour, or null for a var() without a value and without a fallback.
    const luminance = (value, props) => {
      if (value[0] === "#") {
        const [r, g, b] = [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255)
          .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      const args = [""];
      let depth = 0;
      for (const c of value.slice(value.indexOf("(") + 1, -1)) {
        depth += c === "(" ? 1 : c === ")" ? -1 : 0;
        if (c === "," && depth === 0) args.push(""); else args[args.length - 1] += c;
      }
      const [first, ...rest] = args.map((a) => a.trim());
      if (value.startsWith("var(")) {
        const own = first in props ? luminance(props[first], props) : null;
        return own !== null || rest.length === 0 ? own : luminance(rest.join(", "), props);
      }
      const share = parseFloat(rest[1].match(/ (\d+)%$/)[1]) / 100; // color-mix(in oklch, a, b N%)
      return ((1 - share) * Math.cbrt(luminance(rest[0], props)) + share * Math.cbrt(luminance(rest[1].replace(/ \d+%$/, ""), props))) ** 3;
    };
    const LIGHT = { surface: "#ffffff", foreground: "#0a0a0a", header: "#f5f5f5", "muted-foreground": "#737373", hover: "#1f3a5f", "hover-foreground": "#ffffff", frame: "#ffffff", logo: "#0a0a0a" };
    const DARK = { surface: "#171717", foreground: "#fafafa", header: "#262626", "muted-foreground": "#a1a1a1", hover: "#c9d8e6", "hover-foreground": "#0a0a0a", frame: "#0a0a0a", logo: "#fafafa" };
    const PAIRS = [
      [".cw-circle", ".cw-circle"], [".cw-circle:hover", ".cw-circle:hover"], [".cw-panel", ".cw-panel"],
      [".cw-panel-header", ".cw-header-left"], [".cw-panel-header", ".cw-wordmark"], [".cw-panel-header", ".cw-close"],
      [".cw-close:hover", ".cw-close:hover"], ["#cw-fallback-btn", "#cw-fallback-btn"], ["#cw-fallback-btn:hover", "#cw-fallback-btn:hover"],
      ["#cw-fallback-error", "#cw-fallback-error"], ["#cw-fallback-error", "#cw-fallback-error .cw-fe-icon"],
    ];
    const misses = [];
    for (const [instance, more, moreDark] of [["older", {}, {}], ["current", { "hover-header": "#e7e7e7" }, { "hover-header": "#2f2f2f" }]]) {
      const printed = {};
      for (const [role, hex] of Object.entries({ ...LIGHT, ...more })) printed["--cinatra-widget-" + role] = hex;
      for (const [role, hex] of Object.entries({ ...DARK, ...moreDark })) printed["--cinatra-widget-dark-" + role] = hex;
      const darkProps = { ...printed };
      for (const [, name, value] of chromeDark.matchAll(/(--cinatra-widget-[a-z-]+): ([^;]+);/g)) darkProps[name] = value;
      for (const mode of ["light", "dark"]) {
        for (const [groundOf, signOf] of PAIRS) {
          const read = (selector, prop) => {
            const [light, dark] = selector[0] === "#" ? [fallback, fallbackDark] : [chrome, ""];
            return (mode === "dark" && declared(dark, selector, prop)) || declared(light, selector, prop) ||
              read(selector.replace(":hover", ""), prop);
          };
          const [a, b] = [read(groundOf, "background-color"), read(signOf, "color")]
            .map((value) => luminance(value, mode === "dark" ? darkProps : printed));
          const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          if (!(ratio >= 3)) misses.push(`${signOf} ${ratio.toFixed(2)}:1, ${instance} instance, ${mode}`);
        }
      }
    }
    check("theme: with a hover pair of its own, the listed signs have 3:1 or more on their grounds (calculated, at rest and on hover, light and dark)" +
      (misses.length ? ` (${misses.join("; ")})` : ""), misses.length === 0);
  }

  // -------------------------------------------------------------------------
  // THE SIZE AND THE PLACE ON THE SCREEN. The stubs have no layout. This model reads
  // the rule of the panel from the style sheet of the script, puts the inline values
  // of the script on top, and calculates a box. The names below (grow, size, screen, drag)
  // speak of this model and of simulated events, not of a browser. `view` holds the
  // window of `position: fixed` (width, height), the units vw and vh, and `seen`: the
  // visual viewport.
  // -------------------------------------------------------------------------
  async function openStage(view) {
    const captured = newCaptured();
    const env = makeEnv(() => Promise.resolve({ ok: true, status: 200 }), undefined, captured);
    const win = env.sandbox.window;
    const seenHandlers = {};
    const setView = (next, event) => {
      Object.assign(view, next);
      win.innerWidth = view.width;
      win.innerHeight = view.height;
      win.visualViewport = win.visualViewport || {
        addEventListener(type, handler) { (seenHandlers[type] = seenHandlers[type] || []).push(handler); },
      };
      Object.assign(win.visualViewport, { offsetLeft: 0, offsetTop: 0, scale: 1, width: view.width, height: view.height }, view.seen);
      if (event) { for (const h of seenHandlers[event] || []) h({}); }
    };
    setView({});
    let cwWidget = null;
    const box = () => {
      const style = cwWidget.style;
      if (style.display === "none") return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      const rule = String(env.rootEl.shadowRoot.children[0].textContent).match(/\n\.cw-widget \{([^}]*)\}/)[1];
      const value = (inline, name) => inline || rule.match(new RegExp("[ ;]" + name + ": ([^;]+);"))[1];
      const length = (term, whole) => parseFloat(term) *
        (term.endsWith("%") ? whole / 100 : term.endsWith("vw") ? view.vw / 100 : term.endsWith("vh") ? view.vh / 100 : 1);
      const limit = (text, whole) => Math.min(...text.replace(/^(?:min|calc)\(|\)$/g, "").split(", ").map((part) => {
        const [a, b] = part.split(" - ");
        return length(a, whole) - (b ? length(b, whole) : 0);
      }));
      const width = Math.min(parseFloat(style.width), limit(value(style.maxWidth, "max-width"), view.width));
      const height = Math.min(parseFloat(style.height), limit(value(style.maxHeight, "max-height"), view.height));
      const right = view.width - parseFloat(value(style.right, "right"));
      const bottom = view.height - parseFloat(value(style.bottom, "bottom"));
      return { left: right - width, top: bottom - height, right, bottom, width, height };
    };
    captured.rectOf = (el) => (el === cwWidget ? box() : null);
    vm.runInNewContext(WIDGET_SRC, env.sandbox, { filename: "cinatra-widget.js" });
    await flush();
    cwWidget = captured.byClass["cw-widget"];
    const circle = captured.byClass["cw-circle"];
    const closeBtn = captured.byClass["cw-close"];
    const corner = captured.byClass["cw-resize"];
    const page = [env.sandbox.document.body];
    const onDocument = (type, ev) => { for (const h of captured.documentHandlers[type] || []) h(ev); };
    const pressOn = (path) => onDocument("pointerdown", { composedPath: () => path });
    const clickOn = (path, detail = 1) => onDocument("click", { detail, composedPath: () => path });
    const use = (el, detail = 1) => {
      if (detail) { pressOn([el, env.rootEl, ...page]); for (const h of el._mousedownHandlers) h({ clientX: 0, clientY: 0, preventDefault() {}, stopPropagation() {} }); onDocument("mouseup", {}); }
      for (const h of el._clickHandlers) h({ detail, stopPropagation() {} });
    };
    use(circle);
    // The frame speaks on the window, or on a port that it transfers.
    const frameWin = captured.iframeEl.contentWindow;
    const portHandlers = [];
    const port = { posts: [], postMessage(m) { this.posts.push(m); }, addEventListener(type, h) { portHandlers.push(h); }, start() {}, close() {} };
    let seq = 0;
    let session = null;
    const connect = async (onPort) => {
      const ready = { type: "cinatra.embed.ready", protocolVersion: 2, nonce: "stageNonce0123456789abc", seq };
      for (const l of env.messageListeners) l({ origin: INSTANCE_ORIGIN, source: frameWin, data: ready, ports: onPort ? [port] : [] });
      await flush(30);
      session = { onPort, correlationId: (onPort ? port.posts[0] : captured.windowPosts[0].msg).correlationId };
    };
    const reportHeight = async (height) => {
      const data = { type: "cinatra.embed.resize", protocolVersion: 2, correlationId: session.correlationId, seq: ++seq, height };
      for (const h of session.onPort ? portHandlers : env.messageListeners) h({ origin: INSTANCE_ORIGIN, source: frameWin, data });
      await flush();
    };
    // Drags the top left corner by (dx, dy). A release beside the panel sends the
    // click to the page.
    const dragCorner = (dx, dy, releasedOn) => {
      const from = box();
      pressOn([corner, cwWidget, env.rootEl, ...page]);
      for (const h of corner._mousedownHandlers) h({ clientX: from.left, clientY: from.top, preventDefault() {}, stopPropagation() {} });
      onDocument("mousemove", { clientX: from.left + dx, clientY: from.top + dy });
      onDocument("mouseup", {});
      if (releasedOn) clickOn(releasedOn);
    };
    const size = () => { const b = box(); return `${b.width} by ${b.height}`; };
    const isOpen = () => cwWidget.style.display !== "none" && circle.style.display === "none";
    // The panel stands 24px from the right and the bottom of the part that shows,
    // and nothing of it is outside.
    const onScreen = () => {
      const b = box();
      const v = win.visualViewport;
      return b.right === v.offsetLeft + v.width - 24 && b.bottom === v.offsetTop + v.height - 24 &&
        b.left >= v.offsetLeft + 24 && b.top >= v.offsetTop + 24;
    };
    return { captured, rootEl: env.rootEl, view, setView, box, size, isOpen, onScreen, circle, closeBtn, cwWidget, page, onDocument, pressOn, clickOn, use, connect, reportHeight, dragCorner };
  }

  // The frame reports the height of its content. The panel adds its own 55px: the
  // header and the two edges. 500 is between the floor (460) and the cap (752).
  for (const onPort of [false, true]) {
    const stage = await openStage({ width: 1280, height: 800, vw: 1280, vh: 800 });
    await stage.connect(onPort);
    await stage.reportHeight(500);
    check(`grow: a reported height of 500 sets a panel height of 555px (${onPort ? "port" : "window"})`, stage.cwWidget.style.height === "555px");
    await stage.reportHeight(100);
    const floor = stage.cwWidget.style.height;
    await stage.reportHeight(5000);
    check(`grow: a reported height of 100 sets 460px, one of 5000 sets the window less 48px (${onPort ? "port" : "window"})`,
      floor === "460px" && stage.cwWidget.style.height === "752px");
  }

  // A resize drag starts from the size on the screen. The wanted size (580 by 852 here)
  // is larger than the window allows, so a drag that starts from it does nothing at first.
  {
    const stage = await openStage({ width: 500, height: 900, vw: 500, vh: 900 });
    await stage.connect(false);
    await stage.reportHeight(5000);
    const before = stage.size();
    stage.setView({ height: 700, vh: 700 }, "resize");
    const capped = stage.size();
    check("size: in a window of 500 by 700px the box is 452 by 652px", before === "452 by 852" && capped === "452 by 652");
    stage.dragCorner(100, 100);
    check("size: there a drag of 100px to the inside makes the box 100px narrower and 100px lower", stage.size() === "352 by 552");
    stage.dragCorner(-500, -500);
    const largest = stage.size();
    stage.dragCorner(60, 60);
    check("size: there, after a drag past both limits, the next drag starts from the limits", largest === "452 by 652" && stage.size() === "392 by 592");
  }

  // The visual viewport.
  {
    const stage = await openStage({ width: 1440, height: 900, vw: 1440, vh: 900 });
    const opened = stage.size();
    await stage.connect(false);
    await stage.reportHeight(5000);
    check("screen: in a window of 1440 by 900px the box opens at 580 by 460px, grows to 852px and has no inline place",
      opened === "580 by 460" && stage.size() === "580 by 852" && stage.onScreen() && !stage.cwWidget.style.right && !stage.cwWidget.style.bottom);
  }
  {
    const stage = await openStage({ width: 360, height: 740, vw: 360, vh: 740 });
    const opened = stage.box();
    check("screen: in a window of 360 by 740px the box opens at 312 by 460px", stage.size() === "312 by 460" && stage.onScreen());
    stage.setView({ seen: { width: 360, height: 440 } }, "resize");
    check("screen: with a visual viewport of 360 by 440px (a keyboard of 300px) the box is 312 by 392px and inside it", stage.size() === "312 by 392" && stage.onScreen());
    stage.setView({ seen: { width: 360, height: 440, offsetTop: 180 } }, "scroll");
    check("screen: the box follows that visual viewport when it moves by 180px", stage.size() === "312 by 392" && stage.onScreen());
    stage.setView({ seen: null }, "resize");
    check("screen: with the full visual viewport the box is back at its size and its place", JSON.stringify(stage.box()) === JSON.stringify(opened));
  }
  {
    // A page 500px wide on a phone of 360 by 740px, whose address bar takes 56px.
    const stage = await openStage({ width: 500, height: 1028, vw: 360, vh: 740, seen: { width: 360, height: 684 } });
    await stage.connect(false);
    await stage.reportHeight(5000);
    check("screen: on a page 500px wide with a visual viewport of 360 by 684px the box is 312 by 636px and inside it", stage.size() === "312 by 636" && stage.onScreen());
    stage.setView({ seen: { width: 360, height: 684, offsetLeft: 140, offsetTop: 344 } }, "scroll");
    check("screen: the box follows that visual viewport when it moves by 140px and 344px", stage.size() === "312 by 636" && stage.onScreen());
    const still = JSON.stringify(stage.box());
    stage.setView({ seen: { width: 180, height: 342, offsetLeft: 200, offsetTop: 400, scale: 2 } }, "resize");
    stage.setView({ seen: { width: 180, height: 342, offsetLeft: 160, offsetTop: 350, scale: 2 } }, "scroll");
    check("screen: the box does not change on a resize and a scroll of the visual viewport at scale 2", JSON.stringify(stage.box()) === still);
    stage.use(stage.closeBtn);
    stage.use(stage.circle);
    check("screen: a panel that opens at scale 2 has no inline place and no inline limit",
      ["right", "bottom", "maxWidth", "maxHeight"].every((name) => !stage.cwWidget.style[name]));
  }

  // The click that ends a drag. The browser sends it to the button only when the
  // release is on the button; else it goes to the page, or there is none.
  {
    const stage = await openStage({ width: 1280, height: 800, vw: 1280, vh: 800 });
    const { circle, closeBtn, page, onDocument } = stage;
    stage.use(closeBtn);
    const dragCircle = (x, y) => {
      stage.pressOn([circle, stage.rootEl, ...page]);
      for (const h of circle._mousedownHandlers) h({ clientX: 30, clientY: 30, preventDefault() {} });
      onDocument("mousemove", { clientX: x, clientY: y });
      onDocument("mouseup", {});
    };
    dragCircle(1270, 790);
    for (const h of circle._clickHandlers) h({ detail: 1, stopPropagation() {} });
    check("drag: a drag of the round button that ends on the button does not open the panel", !stage.isOpen());
    dragCircle(1279, 799);
    stage.clickOn(page);
    stage.use(circle, 0);
    check("drag: after a drag of the round button that ends beside it, the first click of a key opens the panel", stage.isOpen());

    stage.dragCorner(-200, -900, page);
    check("drag: a resize drag past the height limit, released on the page, does not close the panel", stage.isOpen() && stage.box().height === 752);
    stage.pressOn(page);
    stage.clickOn(page);
    check("drag: the next click on the page closes the panel", !stage.isOpen());
    stage.use(circle);
    stage.dragCorner(-10, -10); // released outside the browser: no click at all
    stage.clickOn(page, 0);
    check("drag: after a drag without a click, a click of a key on the page closes the panel", !stage.isOpen());
    check("drag: the script listens for pointerdown in the capture phase", stage.captured.documentCaptures.pointerdown === true);
  }

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
