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
      focus() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0 }; },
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
    addEventListener() {},
    documentElement: { clientWidth: 1280, clientHeight: 800 },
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
  return { clickHandlers: [], byClass: {}, iframeEl: null, iframeSrc: null, windowPosts: [], invalidations: [] };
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
  // THE WINDOW AND THE ROUND BUTTON: the script runs on the stubs, and each check sends it
  // the events of a browser. An event goes from the window down to its target and back up,
  // and a timer of the script runs after the whole release (its events come in one task).
  // The stubs have no layout: `boxes` holds the box that an element reports.
  // -------------------------------------------------------------------------
  const startWindow = async ({ visualViewport, clickOn = "captor" } = {}) => {
    const captured = newCaptured();
    const env = makeEnv(() => Promise.resolve({ ok: true, status: 200 }), undefined, captured);
    const { document: doc, window: win } = env.sandbox;
    const listeners = [];
    const listen = (target) => {
      target.addEventListener = (type, handler, capture) => listeners.push({ target, type, handler, capture: capture === true });
    };
    const boxes = new Map();
    const focus = []; // each focus() of the script: the element and its `focusVisible`
    const create = doc.createElement;
    let captor = null; // the element that captured the mouse
    doc.createElement = (tag) => {
      const el = create(tag);
      listen(el);
      el.setPointerCapture = (id) => {
        if (id !== 1 && id !== 2) throw new Error("NotFoundError"); // neither the mouse nor the finger
        if (id === 1 && mouse.buttons) captor = el;
      };
      el.hasPointerCapture = (id) => id === 1 && captor === el;
      el.releasePointerCapture = (id) => { if (el.hasPointerCapture(id)) captor = null; };
      el.focus = (options) => focus.push([el, options && options.focusVisible]);
      el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, ...boxes.get(el) });
      return el;
    };
    [doc, win].forEach(listen);
    if (visualViewport) { listen(visualViewport); win.visualViewport = visualViewport; }
    const timers = [];
    env.sandbox.setTimeout = (run) => timers.push(run);
    vm.runInNewContext(WIDGET_SRC, env.sandbox, { filename: "cinatra-widget.js" });
    await flush();

    const pathOf = (target) => {
      if (target === win || target === visualViewport) return [target];
      const path = [];
      for (let at = target; at; at = at.parentNode) path.push(at);
      if (path.includes(env.rootEl.shadowRoot)) path.push(env.rootEl);
      return [...path, doc, win];
    };
    const dispatch = (target, type, init) => {
      const path = pathOf(target);
      let stopped = false;
      const e = {
        type, isTrusted: true, button: 0, buttons: 0, ...(type.startsWith("pointer") && { pointerId: 1, pointerType: "mouse" }), ...init,
        on: target, composedPath: () => path, preventDefault() { e.prevented = true; }, stopPropagation() { stopped = true; },
      };
      for (const capture of [true, false]) {
        for (const at of capture ? [...path].reverse() : path) {
          if (stopped) return;
          for (const l of listeners) if (l.target === at && l.type === type && l.capture === capture) l.handler(e);
        }
      }
    };
    // One task of the browser: the events `types` on `target`, and then a click on `clicked`.
    const send = (target, types, init, clicked) => {
      for (const type of types.split(" ")) dispatch(target, type, init);
      if (clicked) dispatch(clicked, "click", { detail: 1 });
      for (const run of timers.splice(0)) run();
    };
    // The mouse. The first button that goes down sends a pointerdown and the last one that goes up
    // a pointerup; any other one sends a pointermove. All go to the element that captured the
    // mouse, from any place. Without it, a frame of the page keeps what happens above it. The
    // click of the main button goes to the captor or, in another browser, around the press and
    // the release (`clickOn`): to the pressed element, or to the body when the release is on
    // another one.
    const frame = doc.body.appendChild(doc.createElement("iframe"));
    captured.iframeEl = null; // it is not the frame of the assistant
    const mouse = { buttons: 0, clientX: 0, clientY: 0 };
    const mouseSends = (el, types, button, clicked) => {
      if (captor || el !== frame) send(captor || el, types, { ...mouse, button }, clicked);
      if (!mouse.buttons) captor = null;
    };
    let pressed = null;
    const down = (el, button = 0) => {
      const type = mouse.buttons ? "pointermove" : "pointerdown";
      mouse.buttons |= button ? 2 : 1;
      if (!button) pressed = el;
      mouseSends(el, `${type} mousedown`, button);
    };
    const up = (el, button = 0, clicks = !button) => {
      mouse.buttons &= button ? ~2 : ~1;
      const around = el === pressed ? el : doc.body;
      mouseSends(el, `${mouse.buttons ? "pointermove" : "pointerup"} mouseup`, button, clicks && (clickOn === "captor" && captor ? captor : around));
    };
    const move = (el, clientX, clientY) => {
      Object.assign(mouse, { clientX, clientY });
      mouseSends(el, "pointermove mousemove", -1);
    };
    const loseCapture = () => {
      const el = captor;
      captor = null;
      if (el) send(el, "lostpointercapture", { ...mouse });
    };
    // The frame of the assistant tells the height of its content.
    let told = 0;
    const tellHeight = (height) => {
      const tell = (data) => send(win, "message", { origin: INSTANCE_ORIGIN, source: captured.iframeEl.contentWindow, data });
      if (!told) tell({ type: "cinatra.embed.ready", protocolVersion: 2, nonce: "sizeNonce0123456789abcdef", seq: 0 });
      const { correlationId } = captured.windowPosts[0].msg;
      tell({ type: "cinatra.embed.resize", protocolVersion: 2, correlationId, seq: ++told, height });
    };
    // The page: a part of it, and a control that lets no event out.
    const [page, control] = ["p", "button"].map((tag) => doc.body.appendChild(doc.createElement(tag)));
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "mousedown", "mousemove", "mouseup", "contextmenu", "click"]) {
      control.addEventListener(type, (e) => e.stopPropagation());
    }
    const { "cw-circle": button, "cw-widget": panel, "cw-close": close, "cw-resize": corner } = captured.byClass;
    return {
      win, root: doc.documentElement, page, control, frame, button, panel, close, corner, boxes, focus, dispatch, send, mouse, down, up, move, loseCapture, tellHeight,
      click: (el) => { down(el); up(el); },
      enter: (el) => send(el, "click", { detail: 0 }),
      drag: (el, x, y, end) => { Object.assign(mouse, { clientX: 0, clientY: 0 }); down(el); move(end, x, y); up(end); },
      // The size of the browser window, and the space that its scrollbars take.
      setWindow: (width, height, bars = 0, compatMode = "CSS1Compat") => {
        doc.compatMode = compatMode;
        const [view, other] = compatMode === "BackCompat" ? [doc.body, doc.documentElement] : [doc.documentElement, doc.body];
        Object.assign(win, { innerWidth: width, innerHeight: height });
        Object.assign(view, { clientWidth: width - bars, clientHeight: height - bars });
        Object.assign(other, { clientWidth: width, clientHeight: 9000 }); // as high as the whole page
        send(win, "resize");
      },
      isOpen: () => panel.style.display !== "none",
      // "window" or "button": the one that shows.
      shows: () => [["window", panel], ["button", button]].filter(([, el]) => el.style.display !== "none").map(([name]) => name).join(" and "),
    };
  };

  {
    const w = await startWindow();
    const seen = [w.shows()];
    for (const step of [() => w.click(w.button), () => w.click(w.close), () => w.enter(w.button), () => w.enter(w.close)]) { step(); seen.push(w.shows()); }
    check("window: the open window takes the place of the round button, and its close control brings the button back",
      seen.join() === "button,window,button,window,button");
    const expected = [[w.close, false], [w.button, false], [w.close, true], [w.button, true]];
    check("focus: it goes to the close control on opening and to the round button on closing, with the ring after a key and without it after the mouse",
      w.focus.length === 4 && expected.every(([el, ring], i) => w.focus[i][0] === el && w.focus[i][1] === ring));
  }

  {
    const w = await startWindow();
    let got = 0;
    w.control.addEventListener("click", () => { got++; });
    w.click(w.button);
    w.click(w.control);
    check("window: a click on a control of the page that stops its click closes the window, and the control gets it", !w.isOpen() && got === 1);
  }

  {
    // One table for the drag of the round button and of the corner: the orders in which the main
    // button (L) and the right button (R) of the mouse and a finger (F) go down (+) and up (-),
    // and what else can happen in a drag. Each step has an outcome in the second column.
    //
    // Steps. "it", "page", "ctrl", "frame", "out": the mouse moves by 10px, to the dragged element,
    // to the page, to a control of the page that stops each event, to a frame of the page, or out
    // of the browser. "end" is each of the five in turn, "away" is "page" and "ctrl". Lx, Rx: a
    // release that the page does not get; the mouse is then 10px further. Fx: the finger moves and
    // its pointer is cancelled. "cancel": the browser cancels the mouse pointer. "free": the
    // element loses the capture of the mouse. "gone", "back": the widget leaves the page and comes
    // back. "script": a script of the page clicks, and the other part shows. Ls: a script does that
    // while the main button goes up.
    //
    // Outcomes. First what the page got: the target (i, p, c, o; e for "end", a for "away", f for
    // the finger, w for the window) and the buttons that are down, or "v", "x", "^" for a pointer
    // that comes down, is cancelled, goes up, "m" for a menu, "k" for a click; "-" is no event.
    // Then "+" when the element followed this move by 10px, "~" when another step moved it. Then
    // "d" when a next move with the main button moves it, "." when not. "!" is the other
    // part shows now, "?" the same, but for the corner after a click on the page and for the round
    // button after a tap on it only. A third column has the outcomes when that tap changes nothing.
    // Each "L-" sends a click here; Chrome sends none after a right button that went up.
    const table = [
      ["L+ end L- it", "i1d i1+d i0k. i0."],
      ["L+ end Lx it", "i1d i1+d -d i0."],
      ["L+ menu Lx it", "i1d i1md -d i0."],
      ["L+ away Lx L+ away L- it", "i1d i1+d -d i1. a1. a0k.? i0."],
      ["L+ away R+ Lx L+ away R- L- it", "i1d i1+d i3md -d i3. a3. a1. a0k.? i0."],
      ["L+ it Lx L+ out L- it L+ end L- it", "i1d i1+d -d i1. o1. o0. i0. i1d i1+d i0k. i0."],
      ["away L+ it L-", "a0. a1. i1. i0k.?"],
      ["L+ end L- it R+ it R- it", "i1d i1+d i0k. i0. i2m. i2. i0. i0."],
      ["L+ it R+ end L- end R- it", "i1d i1+d i3md i3+d i2k. e2. e0. i0."],
      ["L+ it R+ it R- end L- it", "i1d i1+d i3md i3+d i1d i1+d i0k. i0."],
      ["L+ end R+ L- it R- it", "i1d i1+d i3md i2k. i2. i0. i0."],
      ["L+ end R+ R- L- it", "i1d i1+d i3md i1d i0k. i0."],
      ["L+ it R+ Lx it R- it", "i1d i1+d i3md -d i2. i0. i0."],
      ["L+ it R+ it Rx end L- it", "i1d i1+d i3md i3+d -d i1+d i0k. i0."],
      ["R+ it L+ end L- end R- it", "i2m. i2. i3d i3+d i2k. e2. e0. i0."],
      ["R+ it L+ it R- end L- it", "i2m. i2. i3d i3+d i1d i1+d i0k. i0."],
      ["R+ it R- it L+ end L- it", "i2m. i2. i0. i0. i1d i1+d i0k. i0."],
      ["away R+ it L+ end L- end R- it", "a0. a2m. i2. i3d i3+d i2k. e2. e0. i0."],
      ["away R+ it L+ it R- end L- it", "a0. a2m. i2. i3d i3+d i1d i1+d i0k. i0."],
      ["R+ away L+ away L- away R- away", "i2m. a2. a3. a3. a2k.? a2. a0. a0."],
      ["R+ away L+ away R- away L- away", "i2m. a2. a3. a3. a1. a1. a0k.? a0."],
      ["L+ end F+ L- it Fx it", "i1d i1+d fvd i0k. i0. fx. i0."],
      ["L+ end F+ Fx L- it", "i1d i1+d fvd fxd i0k. i0."],
      ["L+ it F+ it Fx end L- it", "i1d i1+d fvd i1+d fxd i1+d i0k. i0."],
      ["L+ it F+ end L- it Fx it", "i1d i1+d fvd i1+d i0k. i0. fx. i0."],
      ["F+ it L+ it Fx end L- it", "fv. i0. i1d i1+d fxd i1+d i0k. i0."],
      ["F+ it L+ end L- it Fx it", "fv. i0. i1d i1+d i0k. i0. fx. i0."],
      ["L+ it F+ F- L- it", "i1d i1+d fvd f^k.! i0k. i0.", "i1d i1+d fvd f^kd i0k. i0."],
      ["L+ it F+ it F- end L- it", "i1d i1+d fvd i1+d f^k.! e1. e0k. i0.", "i1d i1+d fvd i1+d f^kd i1+d i0k. i0."],
      ["F+ it L+ it F- end L- it", "fv. i0. i1d i1+d f^k.! e1. e0k. i0.", "fv. i0. i1d i1+d f^kd i1+d i0k. i0."],
      ["L+ it F+ end L- it F- it", "i1d i1+d fvd i1+d i0k. i0. f^k.? i0."],
      ["F+ it L+ end L- it F- it", "fv. i0. i1d i1+d i0k. i0. f^k.? i0."],
      ["L+ it blur end L- it", "i1d i1+d wd i1+d i0k. i0."],
      ["L+ it blur Lx it", "i1d i1+d wd -d i0."],
      ["L+ it cancel end L- it", "i1d i1+d ix. e1. e0k. i0."],
      ["L+ it free end L- it", "i1d i1+d -d e1+d e0k. i0."],
      ["L+ it gone away L- away back it", "i1d i1+d -d a1+d a0. a0. -. i0."],
      ["L+ it script end L- it", "i1d i1+d sk.! e1. e0k. i0."],
      ["L+ it Ls it", "i1d i1+d i0k.! i0."],
    ];
    const nexts = {
      "a click": (w, el) => w.click(el),
      "Enter": (w, el) => w.enter(el),
      "a click whose pointerdown the page cancelled": (w, el) => { w.send(el, "pointerdown", { buttons: 1 }); w.send(el, "pointerup", {}, el); },
    };
    const play = async (dragged, steps, finger, clickOn) => {
      const w = await startWindow({ clickOn });
      if (dragged === "corner") w.click(w.button);
      // How far the drag came: both grow by 10 when it follows a move of 10px to the left and up.
      const far = () => (dragged === "button"
        ? [500 - parseFloat(w.button.style.left || "500"), 500 - parseFloat(w.button.style.top || "500")]
        : [parseFloat(w.panel.style.width), parseFloat(w.panel.style.height)]);
      w.boxes.set(w.button, { get left() { return 500 - far()[0]; }, get top() { return 500 - far()[1]; } });
      w.boxes.set(w.panel, { get width() { return far()[0]; }, get height() { return far()[1]; } });
      const follows = (move) => {
        const [x, y] = far();
        move();
        return far()[0] === x + 10 && far()[1] === y + 10;
      };
      const places = { i: w[dragged], p: w.page, c: w.control, o: w.root, w: w.win };
      const letter = (el) => Object.keys(places).find((name) => places[name] === el);
      const got = []; // the events of one step, as the window sees them first
      for (const type of ["pointerdown", "pointerup", "pointercancel", "mousedown", "mousemove", "mouseup", "contextmenu", "click", "blur"]) {
        w.win.addEventListener(type, (e) => got.push(e), true);
      }
      let gone = false;
      let at = "it";
      const el = (where) => {
        if (where === "it") return !gone && w.isOpen() === (dragged === "corner") ? w[dragged] : w.page;
        return { page: w.page, ctrl: w.control, frame: w.frame, out: w.root }[where];
      };
      const move = () => w.move(el(at), w.mouse.clientX - 10, w.mouse.clientY - 10);
      let fingerOn;
      const touch = { pointerId: 2, pointerType: "touch" };
      const does = {
        "L+": () => w.down(el(at)),
        "L-": () => w.up(el(at), 0, at !== "out" && !gone),
        Lx: () => { w.mouse.buttons &= ~1; w.mouse.clientX -= 10; },
        "R+": () => { w.down(el(at), 2); does.menu(); },
        "R-": () => w.up(el(at), 2),
        Rx: () => { w.mouse.buttons &= ~2; },
        "F+": () => { fingerOn = el(finger); w.send(fingerOn, "pointerdown", { ...touch, buttons: 1 }); },
        Fx: () => {
          w.send(fingerOn, "pointermove", { ...touch, button: -1, buttons: 1 });
          w.send(fingerOn, "pointercancel", touch);
        },
        "F-": () => {
          w.send(fingerOn, "pointerup", touch);
          w.send(fingerOn, "mousemove", { clientX: 0, clientY: 0 });
          w.send(fingerOn, "mousedown", { buttons: 1, clientX: 0, clientY: 0 });
          w.send(fingerOn, "mouseup", { clientX: 0, clientY: 0 }, fingerOn);
        },
        menu: () => w.send(el(at), "contextmenu", { ...w.mouse }),
        blur: () => w.send(w.win, "blur"),
        cancel: () => { w.send(w[dragged], "pointercancel"); w.loseCapture(); },
        free: () => w.loseCapture(),
        gone: () => { gone = true; w.loseCapture(); },
        back: () => { gone = false; },
        script: () => w.send(w.isOpen() ? w.page : w.button, "click", { isTrusted: false }),
        Ls: () => {
          w[dragged].addEventListener("mouseup", () => w.dispatch(w.isOpen() ? w.page : w.button, "click", { isTrusted: false }));
          does["L-"]();
        },
      };
      const seen = steps.map((step) => {
        got.length = 0;
        const open = w.isOpen();
        let followed = "";
        const before = far().join();
        if (!does[step]) { at = step; followed = follows(move) ? "+" : ""; }
        else { does[step](); followed = far().join() === before ? "" : "~"; }
        const [first] = got;
        const has = (type) => got.some((e) => e.type === type);
        let what = "-";
        if (first) {
          what = first.isTrusted ? letter(first.on) : "s";
          if (has("pointercancel")) what += "x";
          else if (first.pointerType === "touch") what += has("pointerup") ? "^" : "v";
          else if (first.isTrusted && first.type !== "blur") what += got.findLast((e) => e.type !== "click").buttons;
          what += (has("contextmenu") ? "m" : "") + (has("click") ? "k" : "");
        }
        return { what: what + followed, turned: w.isOpen() !== open };
      });
      // A move with the main button down, and no press before it: a press ends the old drag.
      const drags = () => {
        const before = far().join();
        w.send(w.page, "pointermove mousemove", { button: -1, buttons: 1, clientX: w.mouse.clientX - 10, clientY: w.mouse.clientY - 10 });
        return far().join() !== before;
      };
      return { w, seen, drags };
    };
    // Each step has an outcome, and no two rows have the same ones.
    const doubtful = table.filter(([steps, outcome, other = outcome], i) =>
      [outcome, other].some((one) => steps.split(" ").length !== one.split(" ").length) ||
      table.findIndex((row) => row[1] === outcome) !== i).map(([steps]) => `${steps}: outcomes are not its own`);
    for (const [name, dragged] of [["the round button", "button"], ["the corner of the window", "corner"]]) {
      const wrong = [...doubtful];
      for (const [row, outcome, unchanged = outcome] of table) {
        const ends = row.includes("away") ? ["page", "ctrl"] : ["it", "page", "ctrl", "frame", "out"];
        // No button and no finger of a person goes down outside of the page.
        const places = !/end|away/.test(row) ? [""] : /end [RF]\+/.test(row) ? ends.slice(0, 3) : ends;
        for (const [end, finger, clickOn] of places.flatMap((place) => (row.includes("F") ? ["page", "it"] : ["page"]).flatMap((on) =>
          [[place, on, "captor"], [place, on, "around"]]))) {
          const steps = row.replace(/end|away/g, end).split(" ");
          const counts = (finger === "page") === (dragged === "corner");
          let turned = false;
          let state = "";
          const expected = (counts ? outcome : unchanged).split(" ").map((one, i) => {
            let token = one.replace(/^[ea]/, end[0]).replace(/^f/, finger[0]).replace("?", counts ? "!" : "");
            if (end === "out" && steps[i] === "L-") token = token.replace("k", "");
            if (end === "frame" && one[0] === "e") token = `-${state}`; // the frame keeps the event
            if (turned) token = token.replace(/^i/, "p"); // the dragged element does not show any more
            turned = turned || token.endsWith("!");
            state = token.includes("d") ? "d" : ".";
            return token;
          }).join(" ");
          const seen = [];
          for (let n = 1; n <= steps.length; n++) {
            const { seen: all, drags } = await play(dragged, steps.slice(0, n), finger, clickOn);
            const last = all.at(-1);
            seen.push(last.what + (drags() ? "d" : ".") + (last.turned ? "!" : ""));
          }
          const which = `${steps.join(" ")} (click on ${clickOn}${row.includes("F") ? `, finger on ${finger}` : ""})`;
          if (seen.join(" ") !== expected) wrong.push(`${which}: ${seen.join(" ")} and not ${expected}`);
          for (const [next, useIt] of Object.entries(nexts)) {
            const { w } = await play(dragged, steps, finger, clickOn);
            const open = w.isOpen();
            if (w.button.style.cursor) wrong.push(`${which}: the cursor stays`);
            useIt(w, open ? w.page : w.button);
            if (w.isOpen() === open) wrong.push(`${which}, then ${next}: no change`);
          }
        }
      }
      check(`drag: ${name} follows the main button of the mouse only and until its release, the click of the release changes nothing, the next one counts` +
        (wrong.length ? `; ${wrong.length} wrong, the first ones: ${wrong.slice(0, 3).join("; ")}` : ""), wrong.length === 0);
    }
  }

  {
    const w = await startWindow();
    const presses = [];
    const onPage = []; // the presses that reach the page
    w.win.addEventListener("mousedown", (e) => presses.push(e), true);
    w.win.addEventListener("mousedown", (e) => onPage.push(e));
    w.boxes.set(w.button, { left: 500, top: 400 });
    w.drag(w.button, 3, -3, w.button);
    const opened = w.isOpen();
    w.drag(w.corner, -10, -10, w.page);
    w.click(w.page);
    w.drag(w.button, 4, 0, w.button);
    check("drag: a press of the round button that moves by 3px is a click, one that moves by 4px is a drag",
      opened && !w.isOpen() && w.button.style.left === "504px" && w.button.style.top === "400px");
    check("drag: the press of the mouse on the round button and on the corner selects no text and leaves the focus",
      presses.map((e) => `${[w.button, w.corner, w.page].indexOf(e.on)}${e.prevented ? " prevented" : ""}`).join() === "0 prevented,1 prevented,2,0 prevented");
    check("drag: the press of the mouse on the corner does not reach the page, the other ones do",
      onPage.map((e) => [w.button, w.corner, w.page].indexOf(e.on)).join() === "0,2,0");
  }

  {
    const w = await startWindow();
    let error = "";
    const byScript = { isTrusted: false, pointerId: 0, buttons: 1, clientX: 0, clientY: 0 };
    try { w.send(w.button, "pointerdown", byScript); } catch (e) { error = e.message; }
    w.send(w.page, "pointermove", { ...byScript, button: -1, clientX: 50, clientY: 50 });
    const still = !w.button.style.left;
    w.click(w.button);
    check("drag: a pointerdown that a script sends gives no error and starts no drag, and the next click counts", error === "" && still && w.isOpen());
  }

  {
    const w = await startWindow();
    w.click(w.button);
    w.tellHeight(500);
    const grown = w.panel.style.height;
    w.boxes.set(w.panel, { width: 580, height: 555 });
    w.drag(w.corner, 0, -20, w.page);
    w.tellHeight(600);
    check("size: the window grows with its conversation until a drag of the corner sets the height",
      `${grown} ${w.panel.style.height}` === "555px 575px");
  }

  {
    const w = await startWindow();
    w.click(w.button);
    w.boxes.set(w.panel, { width: 452, height: 652 });
    w.drag(w.corner, 100, 100, w.page);
    check("size: a drag of the corner starts from the drawn size, not from the wanted one",
      w.panel.style.width === "352px" && w.panel.style.height === "552px");
  }

  for (const [mode, width, height, bars, limit] of [
    ["CSS1Compat", 1000, 700, 15, "937px 637px"],
    ["BackCompat", 1100, 760, 20, "1032px 692px"],
  ]) {
    const w = await startWindow();
    w.setWindow(width, height, bars, mode);
    w.click(w.button);
    w.boxes.set(w.panel, { width: 580, height: 460 });
    w.drag(w.corner, -5000, -5000, w.page);
    const largest = `${w.panel.style.width} ${w.panel.style.height}`;
    w.drag(w.corner, 5000, 5000, w.page);
    check(`size: a drag of the corner stops 48px below the browser window without its scrollbars, and at 320 by 460px (${mode})`,
      largest === limit && `${w.panel.style.width} ${w.panel.style.height}` === "320px 460px");
  }

  for (const [mode, width, height, bars, limit, smaller] of [
    ["CSS1Compat", 1000, 700, 15, "925px 625px", "725px 525px"],
    ["BackCompat", 1100, 760, 20, "1020px 680px", "720px 520px"],
  ]) {
    const w = await startWindow();
    const place = () => `${w.button.style.left} ${w.button.style.top}`;
    w.setWindow(width, height, bars, mode);
    const before = place(); // nobody moved it: the style sheet holds its place
    w.drag(w.button, 5000, 5000, w.button);
    const first = place();
    w.setWindow(800, 600, bars, mode);
    const then = place();
    w.setWindow(width, height, bars, mode);
    const back = place();
    w.setWindow(width + 100, height + 100, bars, mode);
    check(`drag: the round button stops at the scrollbars, stays on the screen when the browser window gets smaller, and then goes back to its place (${mode})`,
      !/px/.test(before) && [first, then, back, place()].join() === [limit, smaller, limit, limit].join());
  }

  {
    // A phone of 360 by 740px. Its keyboard takes the lower 300px, then the part that shows
    // moves down by 100px. The box stands where the script puts its lower edge.
    const seen = { width: 360, height: 740, offsetLeft: 0, offsetTop: 0, scale: 1 };
    const w = await startWindow({ visualViewport: seen });
    w.boxes.set(w.panel, { right: 336, get bottom() { return 740 - parseFloat(w.panel.style.bottom || "24"); } });
    w.click(w.button);
    seen.height = 440;
    w.send(seen, "resize");
    const { bottom, maxWidth, maxHeight } = w.panel.style;
    seen.offsetTop = 100;
    w.send(seen, "scroll");
    check("size: the window stays in the part of the page that shows above the keyboard of a phone, and follows it",
      bottom === "324px" && /\b392px\b/.test(maxHeight) && /\b312px\b/.test(maxWidth) && w.panel.style.bottom === "224px");
  }

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
