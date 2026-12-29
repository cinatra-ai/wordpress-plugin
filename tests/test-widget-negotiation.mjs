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
// source-window binding, one context per frame, the resize clamp, the closed
// uplink type set (the retired apply signal is dropped, cinatra#4847), and the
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
// happen), any fetch (which must never happen), and any wp.data invalidation
// (which must never happen: the widget does not refresh the editor).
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

// In the page: each parent up to the root element holds the element (`isConnected` in a
// browser). An element that the script makes and never inserts is not in the page.
function inPage(el) {
  if (!el || el._tag === "html") return !!el;
  return el.host ? inPage(el.host) : !!el.parentNode && el.parentNode.children.includes(el) && inPage(el.parentNode);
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
      set className(v) {
        this._className = v;
        // A check finds an element by its class only while the element is in the page.
        if (captured) { Object.defineProperty(captured.byClass, v, { configurable: true, get: () => (inPage(this) ? this : undefined) }); }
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
        } else if (type === "load") {
          this._loadHandlers.push(handler);
        }
      },
      removeEventListener() {},
      querySelector() { return null; },
      attachShadow() {
        attachShadowCount++;
        const sh = makeStubEl(false);
        sh.host = this;
        if (isRoot) { this.shadowRoot = sh; }
        return sh;
      },
      focus() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0 }; },
    };
    if ((tag || "div") === "iframe") {
      // The frame window: the bridge captures it as `frameWindow` and posts the
      // CONTEXT message to it (addressed to the Cinatra origin). Record every post.
      const frameWindow = {
        postMessage(msg, targetOrigin) {
          if (captured) { captured.windowPosts.push({ msg, targetOrigin }); }
        },
      };
      // As in a browser: a frame has a window only while it is in the page.
      Object.defineProperty(el, "contentWindow", { get: () => (inPage(el) ? frameWindow : null) });
      if (captured) { captured.iframeEl = el; }
    }
    return el;
  }

  const rootEl = sharedRoot || makeStubEl(true);

  const html = makeStubEl(false, "html");
  Object.assign(html, { clientWidth: 1280, clientHeight: 800 });
  const [head, body] = ["head", "body"].map((tag) => html.appendChild(makeStubEl(false, tag)));
  body.appendChild(rootEl);

  const documentStub = {
    getElementById(id) { return id === "cinatra-root" ? rootEl : null; },
    createElement(tag) { return makeStubEl(false, tag); },
    createElementNS() { return makeStubEl(false, "svg"); },
    querySelector() { return null; },
    addEventListener() {},
    documentElement: html,
    head,
    body,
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
      addEventListener(type, handler) { if (type === "message") { messageListeners.push(handler); } },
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
  return { byClass: {}, iframeEl: null, iframeSrc: null, windowPosts: [], invalidations: [] };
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
// getEditedPostAttribute (canonical resource), invalidateResolution (recorded, so
// a test can prove that no message from the frame reaches the editor's store).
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
      !preOpenIframe && inPage(iframe) && srcOk && noTokenInUrl,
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
    //     window height (800) - 48 == 752; RESIZE_MAX_HEIGHT == 20000.
    const cwWidget = captured.byClass["cw-widget"];
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.resize", protocolVersion: 2, correlationId, seq: 1, height: 5000 } });
    await flush();
    const clampedH = cwWidget && parseInt(String(cwWidget.style.height || "0"), 10);
    check("bridge: in-range resize height above the cap is CLAMPED (752px)", clampedH === 752);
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

    // (8) THE CLOSED UPLINK TYPE SET. The retired apply signal (cinatra#4847) is
    //     an unknown type now: nothing happens in the editor, and its high
    //     sequence number is not spent, so the next valid uplink still lands.
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.apply_intent", protocolVersion: 2, correlationId, seq: 999999, viewType: "content_change_proposal", proposalId: "prop-A" } });
    await flush();
    check("bridge: the retired apply signal is dropped (nothing is refreshed in the editor)", captured.invalidations.length === 0);
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.resize", protocolVersion: 2, correlationId: "WRONGcorrelationId012345", seq: 4, height: 500 } });
    await flush();
    check("bridge: an uplink with a wrong correlationId is ignored (height unchanged)", parseInt(String(cwWidget.style.height || "0"), 10) === flooredH);
    deliverToWindow({ origin: INSTANCE_ORIGIN, source: frameWin, data: { type: "cinatra.embed.resize", protocolVersion: 2, correlationId, seq: 4, height: 500 } });
    await flush();
    check(
      "bridge: an unknown uplink with a high seq does NOT starve the gate (a later valid uplink still lands, 500 and the 55px around the frame)",
      parseInt(String(cwWidget.style.height || "0"), 10) === 555,
    );

    // (9) The whole drive stayed offline and popup-free.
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
    // Each boot mints the same ids here, so the stored id gets a value that no boot can mint.
    const [threadKey] = store._map.keys();
    const mintedId = JSON.parse(store.getItem(threadKey)).id;
    const KEPT_THREAD = "KEPTthreadIDofpage1234";
    store.setItem(threadKey, JSON.stringify({ id: KEPT_THREAD, at: firstStoredAt }));
    const second = await bootOpenedBridge(undefined, { localStorage: store });
    second.deliverToWindow({ origin: INSTANCE_ORIGIN, source: second.frameWin, data: readyMsg("threadNonce01234567890b") });
    await flush(30);
    const secondMsg = second.captured.windowPosts[0] && second.captured.windowPosts[0].msg;

    check(
      "reload -> the CONTEXT resumes the SAME thread (history survives the page load)",
      !!firstMsg && !!secondMsg &&
        ID_PATTERN.test(firstMsg.session.threadId) &&
        mintedId === firstMsg.session.threadId &&
        secondMsg.session.threadId === KEPT_THREAD,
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
            entry.id === KEPT_THREAD &&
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
  // THE INSTANCE ID, read by the running widget at mount and again at the send.
  // -------------------------------------------------------------------------
  {
    const sentWith = async (atMount, atSend) => {
      const d = await bootOpenedBridge({ instanceId: atMount });
      if (!d.iframe) return "no frame";
      d.env.sandbox.window.CinatraConfig.instanceId = atSend;
      d.deliverToWindow({ origin: INSTANCE_ORIGIN, source: d.frameWin, data: readyMsg("instanceNonce0123456789") });
      await flush(30);
      return d.captured.windowPosts.map((post) => post.msg.cms.instanceId);
    };
    const longest = "i".repeat(200);
    check("instance id: 200 characters are sent", String(await sentWith(longest, longest)) === longest);
    check("instance id: one that is too long at the send is not sent", (await sentWith("i1", "i".repeat(201))).length === 0);
    check("instance id: a number is sent as text", (await sentWith(42, 42))[0] === "42");
  }

  // -------------------------------------------------------------------------
  // THE WINDOW AND THE ROUND BUTTON. The real script runs on the stubs, a person clicks
  // and drags, and each check reads what the script did to the elements. The stubs have no
  // layout: `boxes` holds the box that an element reports when the script measures it.
  // Four rules of a browser are in the stubs: an event goes from the window down to its
  // target and back up, a press moves the focus to the pressed control or else to the body,
  // an element that does not show cannot be pressed and cannot have the focus, and what the
  // mouse does above a frame goes into the frame, unless an element captured the pointer.
  // After a captured drag one browser sends the click to the element that captured the
  // pointer, another one to the nearest element around the press and the release (`clickOn`).
  // -------------------------------------------------------------------------
  const startWindow = async (visualViewport, clickOn = "captured") => {
    const captured = newCaptured();
    const env = makeEnv(() => Promise.resolve({ ok: true, status: 200 }), undefined, captured);
    const { document: doc, window: win } = env.sandbox;
    const { documentElement: root, body: page } = doc;
    const listeners = [];
    const listen = (target) => {
      const add = target.addEventListener;
      target.addEventListener = (type, handler, capture) => {
        listeners.push({ target, type, handler, capture: capture === true });
        if (add) add.call(target, type, handler);
      };
    };
    const way = (target) => (target === win || target === visualViewport ? [target]
      : target === doc ? [doc, win] : [target, ...way(target.parentNode || target.host || doc)]);
    const send = (target, type, init) => {
      const path = way(target);
      const e = {
        composedPath: () => path,
        preventDefault() { e.prevented = true; },
        stopPropagation() { e.stopped = true; },
        stopImmediatePropagation() { e.stopped = e.ended = true; },
        ...init,
      };
      for (const capture of [true, false]) {
        for (const at of capture ? [...path].reverse() : path) {
          if (e.stopped) return e;
          for (const l of listeners) if (!e.ended && l.target === at && l.type === type && l.capture === capture) l.handler(e);
        }
      }
      return e;
    };
    // On the screen: in the page, and no element around it is hidden.
    const shown = (el) => inPage(el) && (el === root ||
      (el.style.display !== "none" && el.style.visibility !== "hidden" && !el.hidden && shown(el.parentNode || el.host)));
    const boxes = new Map();
    const rings = [];
    let active = page;
    let holder = null; // the element that captured the pointer
    const focused = () => (shown(active) ? active : page);
    const takesFocus = (el) => shown(el) && ["a", "button", "input"].includes(el._tag);
    const create = doc.createElement;
    doc.createElement = (tag) => {
      const el = create(tag);
      listen(el);
      el.focus = (options) => { if (takesFocus(el)) { active = el; rings.push(options && options.focusVisible); } };
      el.blur = () => { if (active === el) active = page; };
      el.setPointerCapture = () => { holder = el; };
      el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, ...boxes.get(el) });
      return el;
    };
    [doc, win, page].forEach(listen);
    page.blur = () => {};
    if (visualViewport) { listen(visualViewport); win.visualViewport = visualViewport; }
    vm.runInNewContext(WIDGET_SRC, env.sandbox, { filename: "cinatra-widget.js" });
    await flush();
    const shadow = env.rootEl.shadowRoot;
    const inShadow = (el) => way(el).includes(shadow);
    Object.defineProperty(doc, "activeElement", { get: () => (inShadow(focused()) ? env.rootEl : focused()) });
    Object.defineProperty(shadow, "activeElement", { get: () => (inShadow(focused()) ? focused() : null) });
    // A step on an element that does not show is an error of its own, and nothing is sent.
    const usable = (el) => {
      if (!shown(el)) check(`a person uses ${el ? el._className || el._tag : "an element"}, but it does not show`, false);
      return shown(el);
    };
    const mouse = { pointerId: 1, pointerType: "mouse", clientX: 0, clientY: 0, button: 0, buttons: 0 };
    const emit = (el, step) => {
      const target = holder || el;
      if (target._tag === "iframe") return {};
      send(target, `pointer${step}`, mouse);
      return send(target, `mouse${step}`, mouse);
    };
    let pressed = null;
    const press = (el, button = 0) => {
      if (!usable(el)) return;
      pressed = el;
      Object.assign(mouse, { clientX: 0, clientY: 0, button, buttons: button === 2 ? 2 : 1 });
      if (!emit(el, "down").prevented) active = takesFocus(el) ? el : page;
    };
    // `x` and `y` count from the press; `over` is the element under the mouse.
    const move = (x, y, over, buttons = mouse.buttons) => {
      Object.assign(mouse, { clientX: x, clientY: y, buttons });
      emit(over, "move");
    };
    const letGo = () => { const el = holder; holder = null; if (el) send(el, "lostpointercapture", mouse); };
    const release = (over) => {
      if (!usable(over)) return;
      const captured = holder;
      mouse.buttons = 0;
      emit(over, "up");
      letGo();
      if (over._tag === "iframe" && !captured) return; // the frame got the release
      const target = captured && clickOn === "captured" ? captured : way(pressed).find((el) => way(over).includes(el));
      if (mouse.button === 0) send(target, "click", { detail: 1 });
    };
    // The browser takes the pointer away, for example for a gesture of the system.
    const cancel = () => { mouse.buttons = 0; if (holder) send(holder, "pointercancel", mouse); letGo(); };
    const click = (el) => { press(el); release(el); };
    // A finger. The mouse events come after a tap only.
    const finger = { pointerId: 2, pointerType: "touch", clientX: 0, clientY: 0, button: 0, buttons: 1 };
    const swipe = (el, dx, dy) => {
      if (!usable(el)) return;
      send(el, "pointerdown", finger);
      send(el, "pointermove", { ...finger, clientX: dx, clientY: dy });
      send(el, "pointerup", { ...finger, clientX: dx, clientY: dy, buttons: 0 });
    };
    const tap = (el) => {
      swipe(el, 0, 0);
      for (const step of ["mousemove", "mousedown", "mouseup"]) send(el, step, { clientX: 0, clientY: 0 });
      send(el, "click", { detail: 1 });
    };
    // The Tab key moves the focus to `el`. Enter then makes a click with `detail` 0.
    const tabTo = (el) => { if (usable(el)) active = el; };
    const enter = (el) => { tabTo(el); if (focused() === el) send(el, "click", { detail: 0 }); };
    const escape = () => { for (const type of ["keydown", "keyup"]) send(focused(), type, { key: "Escape", code: "Escape" }); };
    // Press on `el`, move by (dx, dy) to `end`, release there.
    const drag = (el, dx, dy, end) => { press(el); move(dx, dy, end); release(end); };
    // The size of the browser window, and the space that its scrollbars take.
    const setWindow = (width, height, bars = 0) => {
      Object.assign(win, { innerWidth: width, innerHeight: height });
      Object.assign(root, { clientWidth: width - bars, clientHeight: height - bars });
      send(win, "resize");
    };
    // A message of the assistant. Its frame is there from the first opening on.
    let seq = 0;
    const assistant = (type, fields) => {
      const say = (data) => env.messageListeners.forEach((l) =>
        l({ origin: INSTANCE_ORIGIN, source: captured.iframeEl.contentWindow, data: { protocolVersion: 2, ...data } }));
      if (!seq) say({ type: "cinatra.embed.ready", nonce: "windowNonce0123456789abc", seq: 0 });
      const { correlationId } = captured.windowPosts[0].msg;
      say({ type: `cinatra.embed.${type}`, correlationId, seq: ++seq, ...fields });
    };
    const assistantAsks = () => assistant("focus", { focus: true });
    const { "cw-circle": button, "cw-widget": panel, "cw-close": close, "cw-resize": corner, "cw-a11y-live": status } = captured.byClass;
    const [input, link, control, pageFrame] = ["input", "a", "button", "iframe"].map((tag) => page.appendChild(doc.createElement(tag)));
    captured.iframeEl = null; // the frame of the page is not the frame of the assistant
    return {
      root, send, shown, boxes, rings, focused, press, move, release, cancel, click, swipe, tap, tabTo, enter, escape, drag,
      setWindow, assistant, assistantAsks, mouse, page, input, link, control, pageFrame, assistantFrame: () => captured.iframeEl,
      button, panel, close, corner, status, css: shadow.children[0].textContent,
    };
  };

  {
    const { shown, rings, click, enter, button, panel, close } = await startWindow();
    const before = shown(button) && !shown(panel);
    click(button);
    const opened = shown(panel) && shown(close) && !shown(button);
    click(close);
    check("window: on opening the window shows and the round button does not, the close control turns this back",
      before && opened && !shown(panel) && shown(button));
    enter(button);
    enter(close);
    check("window: the script asks for the focus ring after a key and not after the mouse", rings.join() === "false,false,true,true");
  }

  {
    // Each way to close the window with each way to open it again.
    const closings = [
      ["a click on the close control", (w) => w.click(w.close), "button", "the round button"],
      ["Enter on the close control", (w) => w.enter(w.close), "button", "the round button"],
      ["a click beside the window", (w) => w.click(w.page), "page", "the page"],
      ["a click into an input of the page", (w) => w.click(w.input), "input", "that input"],
      ["a click on a link of the page", (w) => w.click(w.link), "link", "that link"],
      ["Enter on a link of the page", (w) => w.enter(w.link), "link", "that link"],
    ];
    const openings = [(w) => w.click(w.button), (w) => w.enter(w.button), (w) => w.assistantAsks()];
    for (const [name, closeIt, place, placeName] of closings) {
      const runs = [];
      for (const openIt of openings) {
        const w = await startWindow();
        w.click(w.button);
        closeIt(w);
        const closed = !w.shown(w.panel) && w.focused() === w[place];
        openIt(w);
        runs.push(closed && w.shown(w.panel) && w.focused() === w.close);
      }
      check(`focus: ${name} closes the window with the focus on ${placeName}; the mouse, Enter or a request of the assistant opens it with the focus on the close control`,
        runs.join() === "true,true,true");
    }
    const w = await startWindow();
    w.click(w.button);
    w.tabTo(w.input);
    w.assistantAsks();
    check("focus: a request of the assistant while the window is open leaves the focus where it is",
      w.shown(w.panel) && w.focused() === w.input);
    const kept = [];
    for (const place of ["close", "input"]) {
      const e = await startWindow();
      e.click(e.button);
      e.tabTo(e[place]);
      e.escape();
      kept.push(e.shown(e.panel) && !e.shown(e.button) && e.focused() === e[place]);
    }
    check("focus: Escape keeps the window open and the focus where it is, on the close control and in an input of the page",
      kept.join() === "true,true");
  }

  {
    // A control of the page that lets no other element see its click.
    const stops = [
      ["stopPropagation", (el, got) => el.addEventListener("click", (e) => { got.push("click"); e.stopPropagation(); })],
      ["stopImmediatePropagation in the capture phase", (el, got) => el.addEventListener("click", (e) => { got.push("click"); e.stopImmediatePropagation(); }, true)],
    ];
    for (const [name, stop] of stops) {
      const runs = [];
      for (const use of ["click", "enter"]) {
        const w = await startWindow();
        const got = [];
        stop(w.control, got);
        w.click(w.button);
        w[use](w.control);
        runs.push(!w.shown(w.panel) && w.shown(w.button) && got.join() === "click" && w.focused() === w.control);
      }
      check(`window: a click or Enter on a control of the page that calls ${name} closes the window; the control gets its click and keeps the focus`,
        runs.join() === "true,true");
    }
  }

  {
    // A control of the page that lets no other element see its press.
    const w = await startWindow(undefined, "around");
    w.control.addEventListener("pointerdown", (e) => e.stopPropagation());
    w.click(w.button);
    w.boxes.set(w.panel, { width: 580, height: 460 });
    w.drag(w.corner, 100, 0, w.page);
    const open = w.shown(w.panel);
    w.click(w.control);
    check("window: after a drag of the corner, a click on a control of the page that stops its press closes the window", open && !w.shown(w.panel));
  }

  {
    const { click, assistant, button, status } = await startWindow();
    const region = () => status && `${status.getAttribute("role")}, ${status.getAttribute("aria-live")}: ${status.textContent || ""}`;
    click(button);
    const steps = [region()];
    for (const [liveRegion, politeness] of [
      ["The answer is ready.", "polite"], ["The connection is lost.", "assertive"], ["The connection is back.", "polite"], ["Not for this region.", "off"],
    ]) {
      assistant("a11y", { liveRegion, politeness });
      steps.push(region());
    }
    check('status: before the first message the region for screen readers is in the page, with role="status" and aria-live="polite"',
      steps[0] === "status, polite: ");
    check("status: a message sets its text and its politeness, assertive too, and the next polite message sets it back",
      steps.slice(1, 4).join("|") === "status, polite: The answer is ready.|status, assertive: The connection is lost.|status, polite: The connection is back.");
    check("status: a message with another politeness changes nothing", steps[4] === steps[3]);
  }

  {
    const runs = [];
    for (const clickOn of ["captured", "around"]) {
      const { shown, boxes, page, click, drag, button, panel, corner } = await startWindow(undefined, clickOn);
      click(button);
      boxes.set(panel, { left: 24, top: 24, right: 476, bottom: 676, width: 452, height: 652 });
      drag(corner, 100, 100, page);
      const size = `${panel.style.width} ${panel.style.height}`;
      const open = shown(panel);
      click(page);
      runs.push({ size, open, closed: !shown(panel) });
    }
    check("size: a drag of the corner starts from the drawn size (452 by 652px), not from the wanted one",
      runs.every((r) => r.size === "352px 552px"));
    check("size: a drag of the corner that ends on the page keeps the window open, the next click there closes it, wherever the browser sends the click",
      runs.every((r) => r.open && r.closed));
  }

  {
    // Both drags, each with every way to end. `then` is the mouse after the end: its moves
    // go above the page and above the dragged element, with (1) or without (0) the button.
    const drags = [
      ["the corner", "corner", "assistantFrame", { width: 580, height: 460 }, [400, 200], (w) => `${w.panel.style.width} ${w.panel.style.height}`, "320px 460px"],
      ["the round button", "button", "pageFrame", { left: 700, top: 500 }, [-300, -200], (w) => `${w.button.style.left} ${w.button.style.top}${w.button.style.cursor || ""}`, "400px 300px"],
    ];
    const ends = [
      ["the release above a frame", (w, frame) => w.release(frame), [0]],
      ["a cancelled pointer", (w) => w.cancel(), [0]],
      ["a release that no event tells", () => {}, [0, 1]],
      ["a release while the right button stays down", () => {}, [2, 1]],
      ["pointerup alone", (w, frame, el) => w.send(el, "pointerup", w.mouse), [1]],
      ["pointercancel alone", (w, frame, el) => w.send(el, "pointercancel", w.mouse), [1]],
      ["lostpointercapture alone", (w, frame, el) => w.send(el, "lostpointercapture", w.mouse), [1]],
    ];
    for (const [name, key, frameKey, box, [dx, dy], read, result] of drags) {
      const pressed = async () => {
        const w = await startWindow();
        if (key === "corner") w.click(w.button);
        const el = w[key];
        w.boxes.set(key === "corner" ? w.panel : el, box);
        w.press(el);
        w.move(dx / 2, dy / 2, w.page);
        return { w, el, frame: key === "corner" ? w[frameKey]() : w[frameKey] };
      };
      for (const [endName, end, then] of ends) {
        const { w, el, frame } = await pressed();
        w.move(dx, dy, frame);
        end(w, frame, el);
        const places = [];
        for (const buttons of then) {
          for (const over of [w.page, el]) { w.move(-90, -90, over, buttons); places.push(read(w)); }
        }
        check(`drag: ${name} follows the mouse above a frame and stops with ${endName}; a later move of the mouse changes nothing`,
          places.every((p) => p === result) && w.shown(w.panel) === (key === "corner"));
      }
      // A finger comes down on the same element, moves and goes up while the mouse drags.
      const { w, el, frame } = await pressed();
      const half = read(w);
      w.swipe(el, -90, -90);
      const kept = read(w) === half;
      for (const type of ["pointercancel", "lostpointercapture"]) w.send(el, type, { pointerId: 2, pointerType: "touch", buttons: 0 });
      w.move(dx, dy, frame);
      w.release(frame);
      check(`drag: a finger on ${name} during a drag with the mouse neither moves nor ends the drag`, kept && half !== result && read(w) === result);
    }
  }

  {
    const w = await startWindow();
    const heights = [];
    const grow = (height) => { w.assistant("resize", { height }); heights.push(w.panel.style.height); };
    w.click(w.button);
    grow(500);
    w.boxes.set(w.panel, { width: 580, height: 555 });
    w.drag(w.corner, 0, 35, w.page);
    heights.push(w.panel.style.height);
    grow(600);
    grow(100);
    check("size: the window grows with the conversation until a drag of the corner; after it, the height stays",
      heights.join() === "555px,520px,520px,520px");
  }

  {
    const w = await startWindow();
    const size = () => `${w.panel.style.width} ${w.panel.style.height}`;
    w.boxes.set(w.button, { left: 700, top: 500 });
    w.swipe(w.button, -300, -200);
    w.press(w.button, 2);
    w.move(-300, -200, w.page);
    w.release(w.page);
    check("drag: a finger and the right mouse button do not drag the round button", w.button.style.left === undefined && !w.shown(w.panel));
    w.tap(w.button);
    const opened = w.shown(w.panel);
    const before = size();
    w.boxes.set(w.panel, { width: 580, height: 460 });
    w.swipe(w.corner, -200, -200);
    check("drag: a tap of a finger opens the window, and a finger does not drag its corner", opened && before === "580px 460px" && size() === before);
  }

  {
    const w = await startWindow();
    let seen = 0;
    w.page.addEventListener("mousedown", () => { seen++; });
    w.click(w.input);
    const start = seen;
    w.boxes.set(w.button, { left: 700, top: 500 });
    w.drag(w.button, -300, -200, w.page);
    const kept = w.focused() === w.input && w.button.style.left === "400px";
    w.click(w.button);
    const before = seen;
    w.boxes.set(w.panel, { width: 580, height: 460 });
    w.drag(w.corner, 100, 0, w.page);
    check("drag: a drag of the round button leaves the focus in the input of the page, a drag of the corner leaves it on the close control",
      kept && w.focused() === w.close && w.panel.style.width === "480px");
    check("drag: the mousedown on the corner does not reach the page", start === 1 && before > start && seen === before);
  }

  {
    // The click that ends the drag goes to the page here, so the round button does not see it.
    const opened = [];
    for (const use of ["tap", "click", "enter"]) {
      const w = await startWindow(undefined, "around");
      w.boxes.set(w.button, { left: 700, top: 500 });
      w.drag(w.button, -5000, -5000, w.page);
      const still = !w.shown(w.panel) && `${w.button.style.left} ${w.button.style.top}` === "0px 0px";
      w[use](w.button);
      opened.push(still && w.shown(w.panel));
    }
    check("drag: the round button stops at the left and the top edge; after a drag that ends beside it, the next tap, click or Enter opens the window",
      opened.join() === "true,true,true");
    const s = await startWindow();
    s.boxes.set(s.button, { left: 700, top: 500 });
    s.drag(s.button, 3, -3, s.button);
    const small = s.button.style.left === undefined && s.shown(s.panel);
    const f = await startWindow();
    f.boxes.set(f.button, { left: 700, top: 500 });
    f.drag(f.button, -4, 0, f.button);
    check("drag: a press that moves by 3px is a click and opens the window, one that moves by 4px is a drag",
      small && f.button.style.left === "696px" && !f.shown(f.panel));
  }

  {
    const { click, drag, setWindow, page, button, panel, corner, css } = await startWindow();
    setWindow(1000, 700, 15);
    click(button);
    drag(corner, -5000, -5000, page);
    check("size: a drag of the corner stops 48px below the window without its scrollbars (985 by 685px)",
      panel.style.width === "937px" && panel.style.height === "637px");
    const [, width, height] = css.match(/\.cw-widget \{[^}]*max-width: ([^;]+); max-height: ([^;]+);/) || [];
    check("size: the style sheet limits the window by 100%, which leaves out the scrollbars, in width and in height",
      width === "min(100% - 48px, 100vw - 48px)" && height === "min(100% - 48px, 100vh - 48px)");
  }

  {
    // A phone of 360 by 740px. Its keyboard takes the lower 300px, then the part that shows
    // moves down the page by 100px. The box stands where the script puts its lower edge.
    const seen = { width: 360, height: 740, offsetLeft: 0, offsetTop: 0, scale: 1 };
    const { send, boxes, click, button, panel } = await startWindow(seen);
    boxes.set(panel, { right: 336, get bottom() { return 740 - parseFloat(panel.style.bottom || "24"); } });
    click(button);
    const before = panel.style.bottom;
    seen.height = 440;
    send(seen, "resize");
    check("size: when the keyboard of a phone opens, the window moves up by its height and is at most as high as the rest less 48px",
      before === "" && panel.style.bottom === "324px" && panel.style.maxHeight === "min(100% - 48px, 100vh - 48px, 392px)");
    check("size: on a phone the window is at most as wide as the part that shows less 48px, and never wider than the style sheet allows",
      panel.style.maxWidth === "min(100% - 48px, 100vw - 48px, 312px)");
    seen.offsetTop = 100;
    send(seen, "scroll");
    check("size: when the part that shows moves down by 100px, the window follows it", panel.style.bottom === "224px");
  }

  {
    const { root, shown, click, drag, setWindow, button, panel, close } = await startWindow();
    const place = () => `${button.style.left} ${button.style.top}`;
    drag(button, 200, 100, button);
    const still = !shown(panel);
    click(button);
    check("drag: the click that ends a drag of the round button does not open the window, the next click does",
      still && shown(panel));
    click(close);
    const kept = place();
    setWindow(150, 120);
    check("drag: the round button keeps the place it was dragged to, and stays on the screen when the browser window gets smaller",
      kept === "200px 100px" && place() === "90px 60px");
    setWindow(1000, 700, 15);
    drag(button, 5000, 5000, button);
    const limit = place();
    setWindow(800, 600, 15);
    check("drag: the round button stops at the scrollbars (15px), in a drag and when the browser window gets smaller",
      limit === "925px 625px" && place() === "725px 525px");
    root.clientHeight = 9000; // a page without a doctype
    drag(button, 5000, 5000, button);
    check("drag: the round button stops at the edge of the window when the root element is higher than the window",
      place() === "725px 540px");
  }

  // -------------------------------------------------------------------------
  // THE RULES OF A HOVER, with a theme in which each colour is different. For each control the
  // check reads the ground and the ink from the rules with exactly its selector, in the style
  // sheet that the running script makes and in the fallback style sheet, and puts in the values
  // of the theme. Nothing is hovered or drawn: another rule for the same element is not seen.
  // The dark rule of the script holds for the elements of the script only.
  // -------------------------------------------------------------------------
  {
    // The literal fallbacks in the light rules of the script: where each one may stand.
    const light = (await startWindow()).css.replace(/\/\*[\s\S]*?\*\//g, "").split("@media (prefers-color-scheme: dark) {")[0];
    const wrong = [];
    for (const [, selectors, body] of light.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
      const inFocus = selectors.split(",").every((s) => /:focus(?:-visible)?$/.test(s.trim()));
      const allowed = inFocus ? /var\(--cinatra-widget-ring(?:-halo|-halo-header)?, #[0-9a-f]{6}\)/g
        : selectors.trim() === ".cw-panel" ? /var\(--cinatra-widget-edge, #[0-9a-f]{6}\)/g : /(?!)/g;
      if (/#[0-9a-f]{3,8}\b/i.test(body.replace(allowed, ""))) wrong.push(selectors.trim());
    }
    check("colour: in the light rules of the script a hex colour is the fallback of the ring in a focus rule, or of the edge of the window",
      wrong.length === 0 && /#[0-9a-f]{6}/.test(light));
  }
  {
    const THEME = {
      "hover": "#1f3a5f", "hover-foreground": "#ffffff", "hover-header": "#e7e7e7", "foreground": "#0a0a0a",
      "dark-hover": "#c9d8e6", "dark-hover-foreground": "#0b0b0b", "dark-hover-header": "#2f2f2f", "dark-foreground": "#fafafa",
    };
    const rulesOf = (css) => Object.fromEntries([...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, selector, body]) =>
      [selector.trim(), Object.fromEntries(body.split(";").map((d) => d.trim().split(": ")).filter((d) => d.length === 2))]));
    const [script, fallback] = [(await startWindow()).css, FALLBACK_CSS].map((css) =>
      css.replace(/\/\*[\s\S]*?\*\//g, "").split("@media (prefers-color-scheme: dark) {").map(rulesOf));
    for (const mode of ["light", "dark"]) {
      const hovered = ([light, dark], control, roles) => {
        const own = [light, ...(mode === "dark" ? [dark] : [])]
          .reduce((all, rules) => ({ ...all, ...rules[control], ...rules[control + ":hover"] }), {});
        const value = (text) => {
          const [, role, instead] = text.match(/^var\(--cinatra-widget-([a-z-]+)(?:, (.*))?\)$/);
          const set = roles["--cinatra-widget-" + role];
          return set ? value(set) : THEME[role] || instead;
        };
        return `${value(own["background-color"])} ${value(own.color)}`;
      };
      const inScript = mode === "dark" ? script[1][".cw-circle, .cw-widget"] : {};
      const [ground, ink, header, text] = ["hover", "hover-foreground", "hover-header", "foreground"]
        .map((role) => THEME[(mode === "dark" ? "dark-" : "") + role]);
      check(`hover: the hover rules of the round button and the fallback button name the two hover colours of the theme (${mode})`,
        hovered(script, ".cw-circle", inScript) === `${ground} ${ink}` && hovered(fallback, "#cw-fallback-btn", {}) === `${ground} ${ink}`);
      check(`hover: the rules of the close control name the header hover and the text colour of the theme (${mode})`,
        hovered(script, ".cw-close", inScript) === `${header} ${text}`);
    }
  }

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
