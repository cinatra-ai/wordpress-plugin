// SPDX-License-Identifier: Apache-2.0
//
// Cinatra CMS assistant widget — THE CANONICAL WIDGET (cinatra#411).
//
// ONE FILE, TWO REPOS, BYTE-IDENTICAL. This file is shipped verbatim as
// cinatra-ai/wordpress-plugin `assets/cinatra-widget.js` and as
// cinatra-ai/drupal-module `js/cinatra-widget.js`. It used to be authored in the
// WordPress copy and hand-mirrored into the Drupal one; two independent protocol-2
// lanes then hardened the two copies in DIFFERENT places, which is exactly the
// failure mode a "hand-mirrored canonical file" invites. It is now ONE file
// carrying the UNION of both lanes' protections, and the drift is a CI-visible
// byte diff rather than a security asymmetry nobody notices.
//
// THERE IS NO BUILD STEP. The CMS difference is a RUNTIME SEAM: the file detects
// which CMS settings broker published its config (`window.CinatraConfig` on
// WordPress, `window.drupalSettings.cinatra` on Drupal) and branches at the four
// places where the two hosts genuinely differ — the config broker, the assistant
// handle, the canonical-resource accessor, and the edit-permission oracle plus its
// in-place refresh sink. Every trust-boundary control below is CMS-INDEPENDENT and
// runs identically on both.
//
// ARCHITECTURE (S5 / cinatra#1221; PROTOCOL 2 by cinatra#2674): the assistant
// conversation is NOT rendered by this file. The Cinatra instance serves the AG-UI
// surface at `/embed/assistant` and THIS widget mounts it in a sandboxed <iframe>
// as the SOLE session owner. This shell keeps only the host-side concerns that
// MUST live on the CMS origin: the launcher/panel chrome and the parent half of
// the §12/§12b parent↔iframe bridge.
//
// WHAT PROTOCOL 2 CHANGED, AND WHY IT IS THE WHOLE POINT (cinatra#2674).
// At protocol 1 this file was a party to the person's sign-in: it ran the hosted
// PKCE handshake through same-origin CMS relays, received the `cwu_` per-user
// bearer back, minted a `cit_` site transport token, and composed BOTH into a
// postMessage BOOTSTRAP. That made the website a HOLDER of a credential that
// belongs to the person and to Cinatra.
//
// That is over. This shell now:
//   * initiates NO sign-in and redeems NO code — the frame runs the whole
//     ceremony on the Cinatra origin, in a top-level Cinatra popup it opens
//     itself, and the credential never leaves the frame;
//   * composes and receives NO bearer — `cwu_` and `cit_` do not appear in CMS
//     plugin/module code at all, and the retired token-broker relays are DELETED
//     (the instance answers the old `/api/widget-auth/{init,token}` pair 410 Gone);
//   * posts ONE inbound message, `cinatra.embed.context`, carrying PUBLIC,
//     UNTRUSTED SELECTORS only (which site, which agent, which CMS resource is
//     on screen) at protocol version literal 2.
// The long-lived `cnx_` connect-site credential is UNCHANGED and stays exactly
// what it was: a backend-only setup/integration credential, used server-to-server
// from the CMS backend, never in the browser and never on this bridge.
//
// TRUST BOUNDARY (§4/§6/§12/§12b) — the UNION, control by control:
//   * THE INSTANCE MUST BE A DIFFERENT ORIGIN FROM THIS PAGE, and the widget
//     REFUSES TO MOUNT when it is not. Everything else rests on that: the
//     credential lives in the frame's memory, and "the site cannot read it" is an
//     ORIGIN guarantee, not a code guarantee. On a shared origin the guarantee is
//     not weakened, it is ABSENT — and a widget that ran there would quietly claim
//     a protection it does not have.
//   * The iframe framing `/embed/assistant` is sandboxed with EXACTLY four
//     tokens: `allow-scripts allow-same-origin allow-popups
//     allow-popups-to-escape-sandbox`. The two popup grants are REQUIRED at
//     protocol 2 and are not optional hardening to be tidied away later: the
//     FRAME opens the hosted sign-in with `window.open`, which a sandbox without
//     `allow-popups` blocks outright, and a popup that merely inherited this
//     sandbox would have no forms and no top-level navigation, so the ceremony
//     could not complete. The escape applies to the window the frame opens, NOT
//     to the frame: no top-navigation, no forms, no modals, no downloads and no
//     pointer-lock are granted here. THIS SHELL still opens no window itself.
//   * The credential guard runs in BOTH directions, BEFORE any field of the
//     envelope is read, and its bounds FAIL CLOSED. A payload carrying a
//     bearer-shaped value is refused on the way out (through `sendToFrame`, the
//     single outbound choke point) and dropped on the way in, on both transports.
//     On the sending side an unknown answer must mean refusal, so a structure too
//     deep to finish walking — or a container the walk cannot enumerate — is
//     treated as carrying a credential.
//     STATED, NOT HIDDEN: fail-closed INBOUND buys confidentiality with
//     availability. The uplink set is closed and every uplink in it is flat
//     primitives, so nothing legitimate is dropped today; a future uplink that
//     nested past the depth bound, or carried a non-plain container, WOULD be
//     dropped rather than read. That is the deliberate trade — the alternative is
//     reading an envelope the walk could not clear, and the frame is the one party
//     that actually holds a bearer.
//   * THE FRAME URL IS AN OUTBOUND PAYLOAD TOO, and it is scanned on its RAW
//     COMPONENTS BEFORE ENCODING. The bridge guard cannot reach the src: it leaves
//     as an HTTP request and lands in history, an access log and a referrer. And
//     `encodeURIComponent` destroys the token boundary the scan matches on, so a
//     finished-string-only scan is bypassable.
//   * PORT-BOUND TRANSPORT (§12b): the iframe creates a MessageChannel and
//     transfers ONE endpoint in the origin/source-gated READY. The parent RETAINS
//     that endpoint and sends the CONTEXT message (plus any later parent→iframe
//     traffic) over it. At protocol 2 this is no longer a credential wall — there
//     is no credential to misdeliver — but it is kept because the property still
//     holds and costs nothing: a same-origin replacement of the frame is a fresh
//     realm that never inherits the entangled endpoint, so it cannot silently
//     take over an established session's channel. A READY transferring MORE than
//     one port is refused outright rather than reduced to its first.
//   * The WINDOW transport remains for a frame that transfers no port; when used
//     it still posts to an EXPLICIT targetOrigin (the Cinatra instance origin),
//     NEVER "*". A deployment hardens by setting `requirePort` in its CMS config,
//     which refuses the port-less READY outright.
//   * Inbound frame messages are accepted ONLY when `event.origin === cinatraOrigin`
//     AND `event.source === iframe.contentWindow` (origin + source-window binding).
//     Steady-state uplinks in PORT mode ride the entangled port (their provenance
//     is the origin-targeted transfer that delivered it — a NARROWING).
//   * READY→CONTEXT: the parent mints a CSPRNG correlationId (≥128-bit), echoes
//     the frame nonce, sends seq=0, and ONE context per DOCUMENT. A refused send
//     is NOT retried — the latch is set before the send and never cleared on
//     failure, so there is no retry storm. A frame that RELOADS is a new document
//     and announces itself with a FRESH nonce: that starts a new EPOCH (old port
//     closed, every binding cleared) so a reloaded frame cannot hang forever with
//     a leaked MessagePort. A REPLAY of the nonce already answered is still
//     ignored. The two compose: exactly one attempt per document, and a new
//     document is not a retry. The parent cannot VERIFY a reload, so the number of
//     epochs is BOUNDED — a frame that manufactures fresh nonces without
//     navigating cannot turn the recovery path into unbounded parent work.
//   * The epoch reset runs AFTER every READY validation. A malformed READY must
//     not be able to tear down an established session on its way to being
//     refused — that would turn a rejected message into a denial of service.
//   * Two INDEPENDENT monotonic seq counters (one per direction) per correlationId,
//     and the CLOSED uplink type set is checked BEFORE the seq gate commits: a
//     message that will be dropped anyway must not spend from a scarce, one-way
//     resource.
//   * Every selector is NORMALIZED TO A STRING ONCE, in one place, and then
//     BOUND-CHECKED in UTF-16 code units against the frame's strict schema. An
//     out-of-bounds OPTIONAL selector is OMITTED (never truncated — a truncated id
//     is a different id); an out-of-bounds REQUIRED instance id means no frame at
//     all rather than a frame that would reject its own context.
//   * apply_intent carries an UNTRUSTED SELECTOR only: the parent re-checks the
//     current user may edit, uses its OWN canonical resource, dedups against a
//     bounded LRU, and does an in-place draft refresh — NO direct content-API
//     egress (#1214: field-apply happens server-side via the CMS MCP integration).
//   * resize height is CLAMPED to the panel cap (clamp, never trust the value).
//
// Security-critical invariants (no apiKey and no bearer of any shape in the
// browser; no token-broker call; no sign-in ceremony on the CMS origin; the
// same-origin refusal; the exact four-token sandbox; explicit targetOrigin;
// source-window binding; the credential-shaped value guard on every send and both
// inbound transports; the raw-component URL scan; the epoch reset ordering; the
// selector bounds; no apply-time egress) are gated by tools/widget-parity-check.mjs
// in CI — the SAME gate, also shipped verbatim to both repos.
//
// ---------------------------------------------------------------------------
// NOTICE (Apache License 2.0)
//
//   Cinatra
//   Copyright (c) Cinatra
//
//   This product includes software developed by Cinatra (https://cinatra.ai).
//   Portions of this file are derived from the Cinatra project
//   (cinatra-ai/cinatra), licensed under the Apache License, Version 2.0.
//   You may obtain a copy of the License at:
//
//       http://www.apache.org/licenses/LICENSE-2.0
//
//   Unless required by applicable law or agreed to in writing, software
//   distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
//   WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the
//   License for the specific language governing permissions and limitations
//   under the License.
//
// Both host projects (the WordPress plugin and the Drupal module) are licensed
// GPL-2.0-or-later as a whole; this vendored file is incorporated under the
// Apache-2.0 grant above, which is GPL-compatible (under GPLv3, which
// "GPL-2.0-or-later" reaches), so both stay distributable on their own directory.
// ---------------------------------------------------------------------------
(function () {
  // ---------------------------------------------------------------------------
  // CMS SEAM 1 of 4 — THE CONFIG BROKER, and the only CMS detection in the file.
  //
  // The browser holds NO credential of any kind — no long-lived key, no broker
  // endpoint, no bearer. All it needs is the instance URL to frame, plus the
  // public selectors it will hand the frame. Each CMS publishes that through its
  // own settings broker, and only its own: WordPress localizes a
  // `window.CinatraConfig` object, Drupal writes `drupalSettings.cinatra`. A page
  // carries one or the other, never both, so the presence of a broker IS the CMS
  // detection — there is nothing to configure and nothing to build.
  // ---------------------------------------------------------------------------
  // Each read is GUARDED, because one of the two globals belongs to the OTHER
  // host and is therefore something else's property on this page. A stray
  // `drupalSettings` planted by an unrelated WordPress plugin — or a hostile
  // getter on it — must not be able to throw this whole IIFE away before the
  // widget mounts.
  function readBroker(read) {
    try {
      var value = read();
      return value && typeof value === 'object' ? value : null;
    } catch (_) {
      return null;
    }
  }
  // The usability probe is guarded TOO, not just the global read. Reaching a
  // foreign object's property is reaching a foreign
  // getter: `wordpressConfig.cinatraUrl` on a Drupal page runs code somebody else
  // wrote, and an exception there would abort this IIFE and take a perfectly valid
  // Drupal widget down with it.
  function brokerUrl(broker) {
    try {
      var url = broker && broker.cinatraUrl;
      return typeof url === 'string' && url ? url : '';
    } catch (_) {
      return '';
    }
  }
  // USABILITY decides, not precedence. A page carries one broker in practice, but
  // "whichever is truthy first" would let an empty `CinatraConfig` left behind by
  // something else on a Drupal page select the WordPress branch and then refuse to
  // mount for want of a cinatraUrl — the widget disabled by a foreign global. The
  // broker that actually carries the instance URL is the one this page was
  // configured with.
  //
  // And the OTHER host's global is only touched if this one's is unusable: on
  // WordPress — the common case — `drupalSettings` is never read at all. A guard
  // contains a throw; it cannot contain a side effect or a getter that never
  // returns, so the cheapest protection is not to look.
  var wordpressConfig = readBroker(function () { return window.CinatraConfig; });
  var wordpressUrl = brokerUrl(wordpressConfig);
  var drupalConfig = null;
  var drupalUrl = '';
  if (!wordpressUrl) {
    drupalConfig = readBroker(function () { return window.drupalSettings && window.drupalSettings.cinatra; });
    drupalUrl = brokerUrl(drupalConfig);
  }
  var CMS = null;
  var config = null;
  // The instance URL is CAPTURED ONCE, here, and every later use reads this
  // capture rather than the broker again. Re-reading a mutable config object at
  // each use is the same class of defect as re-reading the instance id was: the
  // origin the widget validated must be the origin it frames.
  var cinatraUrl = '';
  if (wordpressUrl) {
    CMS = 'wordpress';
    config = wordpressConfig;
    cinatraUrl = wordpressUrl;
  } else if (drupalUrl) {
    CMS = 'drupal';
    config = drupalConfig;
    cinatraUrl = drupalUrl;
  }
  if (!CMS) {
    console.warn('[cinatra] no CMS settings broker carries a cinatraUrl (CinatraConfig | drupalSettings.cinatra); widget not mounted');
    return;
  }
  var rootEl = document.getElementById('cinatra-root');
  if (!rootEl) { console.warn('[cinatra] #cinatra-root not found'); return; }
  if (rootEl.dataset.cinatraMounted === 'true') return;
  // NOTE: data-cinatra-mounted is set at the END of synchronous mount construction
  // (see mountWidget()). The shell no longer pre-flight-negotiates, so it mounts
  // unconditionally at boot; a throw mid-mount still leaves the fallback chrome
  // visible (the marker that hides it is set LAST).

  // ---------------------------------------------------------------------------
  // CMS SEAM 2 of 4 — the `?assistant` value, which is exactly the CMS name.
  //
  // §4: the agent identifier this parent may name. It is a SELECTOR, never an
  // assertion: the instance re-derives the authoritative agent from its own closed
  // host-side table and denies on any mismatch, so naming another site's agent
  // yields a refusal, not that agent. MUST equal the embed page's
  // `session.assistant` agreement check.
  // ---------------------------------------------------------------------------
  var EMBED_ASSISTANT = CMS;

  // ---------------------------------------------------------------------------
  // §12/§12b bridge protocol constants (the byte-level contract both halves pin).
  // Mirror of cinatra-ai/cinatra src/lib/embed/bridge-protocol.ts — kept in sync
  // by review + the parity gate. There is NO arbitrary-tool channel: the message
  // type set is CLOSED.
  //
  // VERSION 2 (cinatra#2674) is deliberately BREAKING. A protocol-1 parent and a
  // protocol-2 frame cannot negotiate at all, which is what makes "the parent can
  // no longer deliver a credential" TRUE rather than merely intended: there is no
  // silent fallback to the retired credential-bearing bootstrap, and the retired
  // inbound type is not even named here, so it cannot be reached by name.
  // ---------------------------------------------------------------------------
  var EMBED_PROTOCOL_VERSION = 2;
  var MSG = {
    ready: 'cinatra.embed.ready',       // iframe -> parent, pre-context (no correlationId)
    context: 'cinatra.embed.context',   // parent -> iframe, PUBLIC SELECTORS ONLY
    resize: 'cinatra.embed.resize',     // iframe -> parent
    focus: 'cinatra.embed.focus',       // iframe -> parent
    a11y: 'cinatra.embed.a11y',         // iframe -> parent
    applyIntent: 'cinatra.embed.apply_intent', // iframe -> parent
  };
  // A CSPRNG base64url id carrying >=128 bits of entropy is >=22 chars; charset +
  // length are enforced so a merely-short/low-entropy id is rejected (§6b).
  var ID_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
  var RESIZE_MAX_HEIGHT = 20000;                 // §5/§B9 schema upper bound
  var APPLY_INTENT_VIEW_TYPES = ['content_change_proposal'];
  var APPLY_LRU_MAX = 64;                         // §6f bounded seen-id LRU

  // ---------------------------------------------------------------------------
  // SELECTOR NORMALIZATION, then the protocol-2 SELECTOR BOUNDS. Both halves are
  // needed and they run in this order.
  //
  // NORMALIZE FIRST, ONCE, IN ONE PLACE. The frame's schema is strict about TYPES
  // as well as keys, so a numeric resource id or a boolean status arriving from a
  // hand-edited settings array would make the whole message unparseable on the
  // other side — a silent dead widget rather than a visible error. Normalizing
  // here is also what lets the credential guard reason simply: after this, every
  // selector is a plain string, so no non-plain container can reach a composed
  // message at all.
  //
  // THEN BOUND-CHECK, IN UTF-16 CODE UNITS. The frame's schema is `.strict()`, so
  // ONE over-long display field rejects the WHOLE message and the session never
  // starts — the frame just sits in its neutral "waiting for host" state forever,
  // with nothing to tell the site owner why. An OPTIONAL selector that would
  // exceed its bound is therefore OMITTED rather than sent: it is a disambiguator,
  // and losing a disambiguator costs far less than losing the session. It is never
  // TRUNCATED — a truncated id is a different id, and a selector that quietly
  // names something else is worse than one that is absent. `String.length` in
  // JavaScript already counts UTF-16 code units, which is exactly the unit the
  // core schema bounds, so a valid non-ASCII selector is not blanked by a byte
  // bound.
  // ---------------------------------------------------------------------------
  var SELECTOR_MAX = {
    siteId: 200,        // site.siteId
    instanceId: 200,    // cms.instanceId (REQUIRED, min 1)
    resourceId: 200,    // cms.resourceId
    resourceType: 200,  // cms.resourceType
    status: 64,         // cms.status
  };
  /** A string, normalized from the CMS's own value; '' when it is not a selector. */
  function asSelector(value) {
    if (value === null || value === undefined) { return ''; }
    if (typeof value === 'string') { return value; }
    // A number or boolean is normalized; anything else (an object, an array) is
    // not a selector and is dropped rather than stringified into nonsense.
    if (typeof value === 'number' || typeof value === 'boolean') { return String(value); }
    return '';
  }
  /** The value when it is a non-empty string within its bound, else null. */
  function boundedSelector(value, max) {
    if (typeof value !== 'string') return null;
    if (value.length === 0 || value.length > max) return null;
    return value;
  }

  // ---------------------------------------------------------------------------
  // CREDENTIAL-SHAPED VALUE GUARD (cinatra#2674) — the second half of "no
  // credential crosses this boundary", mirrored from the core
  // `containsCredentialShapedValue`.
  //
  // The context schema has no `auth`, so there is no credential FIELD. Every
  // remaining field is still a string THIS FILE chooses from CMS state, so a
  // bearer could in principle be smuggled into `cms.resourceId` or a site id by a
  // misconfiguration or a compromised option. Every outbound payload is therefore
  // scanned before it is sent and the send is REFUSED on a hit.
  //
  // This is a CONTAINMENT control, not a secret detector: it cannot recognise a
  // credential that carries no prefix, and it is not asked to. What it guarantees
  // — and what the credential-egress harness pins with synthetic sentinels — is
  // that nothing this shell puts on the bridge (or in the frame URL) can be shaped
  // like one of our bearers, at any depth, in a value or a key.
  // ---------------------------------------------------------------------------
  var CREDENTIAL_VALUE_PREFIXES = ['cwu_', 'cit_', 'cnx_'];
  // A bearer prefix ANYWHERE in the string, at a token boundary — a prefix-only
  // test would let `'Error: cwu_…'` and `'https://x/?t=cit_…'` through, and an
  // error string or a URL is exactly how one arrives there by accident. The
  // boundary class keeps it from firing on a word that merely ENDS in the letters
  // (a fictional 'abccwu_'). Case-insensitive: a value that differs from a
  // credential only by case is a credential someone is trying to sneak past.
  var CREDENTIAL_TOKEN_RE = new RegExp(
    '(?:^|[^A-Za-z0-9])(?:' +
      CREDENTIAL_VALUE_PREFIXES.map(function (p) { return p.slice(0, -1); }).join('|') +
      ')_',
    'i'
  );
  function isCredentialShapedValue(value) {
    return typeof value === 'string' && CREDENTIAL_TOKEN_RE.test(value);
  }
  // EVERY UNKNOWN ANSWER IS "YES". This is the SENDER's guard, so its bounds must
  // fail CLOSED: a structure too deep to finish walking, a container this walk
  // cannot enumerate (a Map, a Set, a cyclic graph), or anything else it cannot
  // positively clear is treated as carrying a credential and the message is
  // refused. The alternative — the receiver-side habit of returning false on "I
  // could not tell" — would make the guard defeatable by nesting, which is exactly
  // the hole it exists to close. Nothing this shell legitimately composes nests
  // more than three deep or holds a non-plain object, so failing closed costs a
  // real message nothing.
  //
  // The same fail-closed answer is the SAFE one inbound as well: an envelope the
  // walk cannot clear is DROPPED rather than read, and dropping an unreadable
  // uplink costs a resize hint, while reading one could put a bearer in this
  // page's DOM.
  // THE WALK IS BOUNDED IN TOTAL WORK, not only in depth. Depth 8 bounds how
  // DEEP it goes; it says nothing about how WIDE.
  // Inbound this guard is the FIRST thing that touches an envelope the frame
  // sent, so an origin-and-source-valid message carrying a sparse array with an
  // enormous `length` would spin the walk through every hole before anything
  // rejected the message — a stall in the CMS admin page, reachable by the one
  // party on the other side of this bridge. A node budget makes every possible
  // input cost the same bounded amount, and exhausting it is another unknown
  // answer, so it fails CLOSED like the rest.
  var CREDENTIAL_SCAN_MAX_NODES = 4096;
  function containsCredentialShapedValue(value, depth, budget) {
    var d = depth || 0;
    var b = budget || { left: CREDENTIAL_SCAN_MAX_NODES };
    if (b.left <= 0) { return true; }
    b.left--;
    if (isCredentialShapedValue(value)) { return true; }
    if (value === null || typeof value !== 'object') { return false; }
    if (d >= 8) { return true; }
    var i;
    var tag = Object.prototype.toString.call(value);
    if (tag === '[object Array]') {
      for (i = 0; i < value.length; i++) {
        if (containsCredentialShapedValue(value[i], d + 1, b)) { return true; }
      }
      return false;
    }
    // Only a plain object can be walked exhaustively with Object.keys; anything
    // else (Map, Set, Date, a cross-realm object, a Proxy) may hold values this
    // walk would never see, so it is refused rather than waved through.
    if (tag !== '[object Object]') { return true; }
    // ENUMERATED LAZILY, and the budget is consulted INSIDE the loop.
    // `Object.keys()` would materialize every own key BEFORE the budget could
    // stop anything, so an envelope with a pathological number of properties
    // would cost a full enumeration and allocation before the first check ran —
    // the budget bounding the walk but not the thing that precedes it. `for…in`
    // + hasOwnProperty covers the same key set
    // (own enumerable string keys — symbols and non-enumerables are invisible to
    // both, which is why a non-plain container is refused above) and stops the
    // moment the budget is spent.
    //
    // RESIDUAL, STATED RATHER THAN CLAIMED AWAY:
    // this bounds the work THIS WALK does — comparisons, recursion, allocations
    // of ours. It cannot bound the engine's own preparation of an enumeration for
    // a pathological object, and no JavaScript-level guard can, short of refusing
    // to look at inbound messages at all. What keeps that bounded in practice is
    // that the frame must first serialize such an object through structured
    // clone, so the cost is at worst matched, never amplified.
    for (var key in value) {
      // The budget is spent BEFORE the ownership test, so a prototype carrying a
      // vast number of enumerable properties cannot run this loop for free.
      if (b.left <= 0) { return true; }
      b.left--;
      if (!Object.prototype.hasOwnProperty.call(value, key)) { continue; }
      // A key is as visible to a logger as a value.
      if (isCredentialShapedValue(key)) { return true; }
      if (containsCredentialShapedValue(value[key], d + 1, b)) { return true; }
    }
    return false;
  }

  // The Cinatra instance origin — the ONLY origin the bridge posts to and the
  // ONLY origin/source it accepts uplinks from. Resolved ONCE, strictly.
  var cinatraOrigin = null;
  try { cinatraOrigin = new URL(cinatraUrl).origin; } catch (_) { cinatraOrigin = null; }
  if (!cinatraOrigin) {
    console.warn('[cinatra] cinatraUrl is not a valid origin; widget not mounted');
    return;
  }

  // PROTOCOL 2 REQUIRES A REAL ORIGIN BOUNDARY. The promise this protocol makes is
  // that the SITE cannot come to possess the person's Cinatra credential: the
  // credential is minted by the frame, held in the frame's memory, and never
  // crosses the postMessage boundary. That promise rests entirely on the frame
  // being a DIFFERENT ORIGIN from the page around it. If an instance is deployed
  // on this site's own origin — a reverse proxy serving Cinatra under the CMS host
  // — then site JavaScript can reach straight into the frame's realm and read what
  // it holds, and the guarantee is not weakened, it is simply absent.
  //
  // Under protocol 1 that arrangement cost nothing new, because the site
  // legitimately held the credential anyway. Under protocol 2 it would make the
  // widget quietly claim a protection it does not have, which is worse than not
  // running. So a same-origin instance is REFUSED here: the fallback chrome stays
  // visible and the operator gets a diagnostic naming the reason.
  var pageOrigin = null;
  try { pageOrigin = window.location && window.location.origin ? window.location.origin : null; } catch (_) { pageOrigin = null; }
  if (pageOrigin && cinatraOrigin === pageOrigin) {
    console.warn('[cinatra] the Cinatra instance is on this site\'s own origin; the assistant needs a separate origin to keep each person\'s sign-in private, so it was not mounted');
    return;
  }

  // ---------------------------------------------------------------------------
  // mountWidget() — builds the Shadow DOM + wires the launcher and the
  // parent-side bridge. Called UNCONDITIONALLY at boot: the capability/contract
  // handshake runs CLIENT-SIDE inside the /embed/assistant iframe against the
  // unified broker surface, and (since protocol 2) so does the sign-in. There is
  // no shell pre-flight and no shell login gate left to condition the mount on.
  //
  // THERE IS NO LOGIN GATE HERE ANY MORE (cinatra#2674). Sign-in is not this
  // shell's business: the frame decides whether the person is signed in and, if
  // not, shows its own sign-in inside the frame and runs the whole ceremony on the
  // Cinatra origin. So the panel has exactly one body — the frame — and the frame
  // is mounted LAZILY on the first panel open (a plain user gesture). Framing an
  // authenticated Cinatra surface on every admin page a permitted editor merely
  // LOOKS at would be a request nobody asked for; until the panel is opened this
  // page makes no request to the instance at all.
  // ---------------------------------------------------------------------------
  function mountWidget() {
  // Idempotency guard: a second copy of this IIFE (a double script include) could
  // already have mounted.
  if (rootEl.dataset.cinatraMounted === 'true' || rootEl.shadowRoot) { return; }
  var shadow = rootEl.attachShadow({ mode: 'open' });
  // The data-cinatra-mounted marker (which hides the fallback chrome) is set at
  // the very END of synchronous mount construction. A throw at any point during
  // mount therefore leaves the fallback visible rather than hiding it over a
  // half-built / dead widget.

  // ---------------------------------------------------------------------------
  // CSS
  // Collapsed: single logo circle (position:fixed, bottom-right).
  // Expanded:  .cw-widget (panel), same anchor. The conversation body is the
  //            mounted <iframe>; the textarea/submit live INSIDE the iframe.
  //            Drag the top-left corner (.cw-resize) to resize width + panel height.
  // ---------------------------------------------------------------------------
  //
  // COLOURS: this script holds no colour literal. Each colour is a custom
  // property of the widget theme (`--cinatra-widget-*`). The CMS server reads
  // the theme of the instance and prints the properties on the host element;
  // a custom property inherits into the shadow tree (`all: initial` does not
  // reset it). When the properties are absent, the fallback is a CSS system
  // colour, in matched pairs (Canvas with CanvasText, ButtonFace with
  // ButtonText). The browser makes no request for the theme.
  var style = document.createElement('style');
  style.textContent = [
    ':host { all: initial; }',

    /* Collapsed logo circle. */
    '.cw-circle {',
    '  position: fixed; bottom: 66px; right: 36px;',
    '  width: 32px; height: 32px; border-radius: 9999px;',
    '  background-color: var(--cinatra-widget-launcher, ButtonFace);',
    '  color: var(--cinatra-widget-logo, ButtonText);',
    '  border: 1.5px solid var(--cinatra-widget-launcher-border, ButtonBorder); cursor: pointer;',
    '  display: flex; align-items: center; justify-content: center;',
    '  box-shadow: 0 4px 16px rgba(0,0,0,0.18);',
    '  transition: background 0.15s; z-index: 10000000;',
    '  touch-action: none;',
    '}',
    '.cw-circle:hover { background-color: var(--cinatra-widget-hover, ButtonFace); }',

    /* Expanded widget: position:fixed container. */
    '.cw-widget {',
    '  position: fixed; bottom: 56px; right: 24px;',
    '  z-index: 10000000;',
    '}',

    /* Resize corner: top-left of widget, drag to resize width+height */
    '.cw-resize {',
    '  position: absolute; top: 0; left: 0;',
    '  width: 20px; height: 20px;',
    '  cursor: nwse-resize;',
    '  z-index: 3;',
    '}',

    /* Panel: fills the widget; header on top, the embed iframe below. */
    '.cw-panel {',
    '  position: absolute; top: 0; left: 0; right: 0; bottom: 0;',
    '  box-sizing: border-box;',
    '  background-color: var(--cinatra-widget-surface, Canvas); color: var(--cinatra-widget-foreground, CanvasText);',
    '  border: 1px solid var(--cinatra-widget-border, ButtonBorder); border-radius: 16px;',
    '  box-shadow: 0 16px 48px rgba(0,0,0,0.2);',
    '  display: flex; flex-direction: column; overflow: hidden;',
    '  z-index: 1;',
    '}',

    /* Panel header */
    '.cw-panel-header {',
    '  padding: 12px 16px; border-bottom: 1px solid var(--cinatra-widget-border, ButtonBorder);',
    '  display: flex; align-items: center; justify-content: space-between;',
    '  background-color: var(--cinatra-widget-header, Canvas); flex-shrink: 0;',
    '}',
    /* The lockup: the gap from the mark to the wordmark is 0.328 of the mark height (14px). */
    '.cw-header-left { display: flex; align-items: center; gap: 4.6px; color: var(--cinatra-widget-logo, CanvasText); }',
    '.cw-wordmark { display: block; color: var(--cinatra-widget-foreground, CanvasText); }',
    '.cw-close {',
    '  background: none; border: none; cursor: pointer;',
    '  font-size: 20px; line-height: 1; color: var(--cinatra-widget-muted-foreground, CanvasText);',
    '  padding: 2px 6px; border-radius: 6px;',
    '  display: flex; align-items: center; justify-content: center;',
    '}',
    '.cw-close:hover { background-color: var(--cinatra-widget-hover, ButtonFace); color: var(--cinatra-widget-hover-foreground, ButtonText); }',

    /* Conversation body: the sandboxed embed iframe fills the panel body. */
    '.cw-frame-host { flex: 1; min-height: 0; display: flex; }',
    '.cw-frame {',
    '  flex: 1; width: 100%; height: 100%; border: none; background-color: var(--cinatra-widget-frame, Canvas);',
    '  display: block;',
    '}',

    /* Visually-hidden aria-live region: the parent mirrors iframe a11y status
       here as textContent (never HTML) so host-page assistive tech is notified. */
    '.cw-a11y-live {',
    '  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;',
    '  overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;',
    '}',

    /* There is deliberately NO login chrome here (cinatra#2674). The sign-in
       affordance — and every message about it — belongs to the Cinatra frame,
       which owns the ceremony. This CMS page renders no auth UI, no auth error,
       and no credential input of any kind. */
  ].join('\n');
  shadow.appendChild(style);

  // WEBFONT POLICY — a CMS-directory rule, not a design choice, and the one place
  // the two hosts disagree about a resource rather than an accessor. Drupal.org
  // requires a module to be FULLY LOCAL: an undisclosed third-party browser
  // request to fonts.googleapis.com would breach it, so the Drupal copy has always
  // fallen back to the system-ui stack already declared in the CSS font-family
  // (Archivo, system-ui, sans-serif). WordPress.org has no such rule and the
  // WordPress copy has always injected the font into the document head (fonts must
  // be in document scope to work inside a shadow root). Both remain true here.
  if (CMS === 'wordpress') {
    var FONT_URL = 'https://fonts.googleapis.com/css2?family=Archivo:ital,wght@0,400;0,500;0,600;1,800&display=swap';
    if (!document.querySelector('link[href="' + FONT_URL + '"]')) {
      var fontLink = document.createElement('link');
      fontLink.rel = 'stylesheet';
      fontLink.href = FONT_URL;
      document.head.appendChild(fontLink);
    }
  }

  // ---------------------------------------------------------------------------
  // SVG builders
  // ---------------------------------------------------------------------------
  var SVG_NS = 'http://www.w3.org/2000/svg';
  // The Cinatra mark and wordmark, ink only. The path data is the logo master,
  // unchanged. The mark is a square of 192 units. The wordmark viewBox is cut to
  // the ink and centred on the height of the C, so the flex row centres the type
  // on the mark. In the lockup the C is 1/1.37 of the mark height.
  var LOGO_VIEWBOX = '0 0 192 192';
  var LOGO_MARK = 'M191.97 93.64 L191.88 91.29 L191.74 88.94 L191.54 86.59 L191.28 84.25 L190.96 81.91 L190.59 79.59 L190.16 77.27 L189.67 74.97 L189.12 72.67 L188.52 70.40 L187.87 68.13 L187.15 65.89 L186.39 63.66 L185.57 61.45 L184.69 59.26 L183.76 57.10 L182.78 54.95 L181.75 52.84 L180.66 50.75 L179.53 48.68 L178.34 46.65 L177.11 44.64 L175.82 42.67 L174.49 40.72 L173.11 38.81 L171.68 36.94 L170.21 35.10 L168.69 33.30 L167.13 31.53 L165.53 29.80 L163.88 28.12 L162.20 26.47 L160.47 24.87 L158.70 23.31 L156.90 21.79 L155.06 20.32 L153.19 18.89 L151.28 17.51 L149.33 16.18 L147.36 14.89 L145.35 13.66 L143.32 12.47 L141.25 11.34 L139.16 10.25 L137.05 9.22 L134.90 8.24 L132.74 7.31 L130.55 6.43 L128.34 5.61 L126.11 4.85 L123.87 4.13 L121.60 3.48 L119.33 2.88 L117.03 2.33 L114.73 1.84 L112.41 1.41 L110.09 1.04 L107.75 0.72 L105.41 0.46 L103.06 0.26 L100.71 0.12 L98.36 0.03 L96.00 0.00 L93.64 0.03 L91.29 0.12 L88.94 0.26 L86.59 0.46 L84.25 0.72 L81.91 1.04 L79.59 1.41 L77.27 1.84 L74.97 2.33 L72.67 2.88 L70.40 3.48 L68.13 4.13 L65.89 4.85 L63.66 5.61 L61.45 6.43 L59.26 7.31 L57.10 8.24 L54.95 9.22 L52.84 10.25 L50.75 11.34 L48.68 12.47 L46.65 13.66 L44.64 14.89 L42.67 16.18 L40.72 17.51 L38.81 18.89 L36.94 20.32 L35.10 21.79 L33.30 23.31 L31.53 24.87 L29.80 26.47 L28.12 28.12 L26.47 29.80 L24.87 31.53 L23.31 33.30 L21.79 35.10 L20.32 36.94 L18.89 38.81 L17.51 40.72 L16.18 42.67 L14.89 44.64 L13.66 46.65 L12.47 48.68 L11.34 50.75 L10.25 52.84 L9.22 54.95 L8.24 57.10 L7.31 59.26 L6.43 61.45 L5.61 63.66 L4.85 65.89 L4.13 68.13 L3.48 70.40 L2.88 72.67 L2.33 74.97 L1.84 77.27 L1.41 79.59 L1.04 81.91 L0.72 84.25 L0.46 86.59 L0.26 88.94 L0.12 91.29 L0.03 93.64 L0.00 96.00 L0.03 98.36 L0.12 100.71 L0.26 103.06 L0.46 105.41 L0.72 107.75 L1.04 110.09 L1.41 112.41 L1.84 114.73 L2.33 117.03 L2.88 119.33 L3.13 120.28 L3.98 120.19 L4.01 120.18 L5.12 120.06 L5.14 120.06 L6.29 119.92 L6.31 119.92 L7.51 119.77 L7.52 119.77 L8.78 119.61 L10.08 119.45 L11.44 119.28 L12.83 119.10 L14.21 118.94 L14.26 118.93 L15.67 118.77 L15.73 118.76 L17.17 118.60 L17.24 118.60 L18.71 118.44 L18.79 118.44 L20.28 118.29 L20.37 118.28 L21.89 118.15 L21.99 118.14 L23.51 118.03 L23.54 118.03 L23.62 118.02 L23.65 118.02 L25.19 117.92 L25.22 117.91 L25.31 117.91 L25.34 117.91 L26.91 117.82 L26.94 117.82 L27.03 117.81 L27.07 117.81 L28.66 117.74 L28.70 117.74 L28.80 117.74 L28.83 117.74 L30.45 117.69 L30.49 117.69 L30.60 117.68 L30.63 117.68 L32.28 117.66 L32.32 117.66 L32.43 117.65 L32.47 117.65 L34.14 117.65 L34.18 117.65 L34.30 117.65 L34.34 117.65 L36.04 117.67 L36.08 117.67 L36.20 117.68 L36.24 117.68 L37.97 117.72 L38.01 117.73 L38.13 117.73 L38.18 117.73 L39.93 117.81 L39.98 117.81 L40.10 117.82 L40.15 117.82 L41.93 117.93 L41.97 117.93 L42.10 117.94 L42.15 117.94 L43.96 118.08 L44.01 118.09 L44.14 118.10 L44.19 118.10 L46.02 118.28 L46.07 118.28 L46.20 118.30 L46.25 118.30 L48.12 118.51 L48.17 118.52 L48.30 118.54 L48.35 118.54 L50.24 118.79 L50.29 118.80 L50.43 118.82 L50.49 118.83 L52.40 119.11 L52.45 119.12 L52.59 119.15 L52.65 119.15 L54.59 119.48 L54.64 119.49 L54.79 119.52 L54.84 119.53 L56.81 119.90 L56.87 119.91 L57.01 119.94 L57.06 119.95 L59.06 120.37 L59.12 120.38 L59.26 120.41 L59.31 120.43 L61.38 120.90 L61.45 120.92 L63.52 121.41 L63.54 121.41 L65.58 121.88 L65.61 121.89 L67.67 122.35 L67.69 122.35 L69.77 122.80 L69.80 122.81 L71.89 123.25 L71.91 123.25 L74.02 123.68 L74.05 123.68 L76.17 124.09 L76.20 124.10 L78.33 124.49 L78.36 124.50 L80.51 124.88 L80.54 124.89 L82.71 125.25 L82.74 125.26 L84.91 125.61 L84.94 125.62 L87.13 125.95 L87.16 125.95 L89.36 126.27 L89.39 126.27 L91.60 126.57 L91.64 126.57 L93.85 126.85 L93.89 126.86 L96.12 127.11 L96.15 127.12 L98.39 127.35 L98.43 127.36 L100.67 127.57 L100.71 127.58 L102.96 127.77 L103.00 127.77 L105.26 127.94 L105.30 127.94 L107.57 128.09 L107.61 128.09 L109.89 128.21 L109.93 128.21 L112.21 128.31 L112.25 128.31 L114.54 128.38 L114.58 128.38 L116.87 128.42 L116.91 128.42 L119.21 128.44 L119.25 128.44 L121.55 128.43 L121.60 128.43 L123.90 128.38 L123.94 128.38 L126.25 128.31 L126.29 128.31 L128.60 128.21 L128.65 128.21 L130.95 128.07 L131.01 128.07 L133.31 127.91 L133.36 127.90 L135.67 127.71 L135.72 127.70 L138.03 127.47 L138.09 127.47 L140.39 127.20 L140.45 127.20 L142.76 126.90 L142.81 126.89 L145.12 126.56 L145.17 126.55 L147.48 126.18 L147.53 126.17 L149.84 125.77 L149.89 125.76 L152.24 125.31 L152.27 125.30 L153.66 125.03 L153.69 125.02 L155.04 124.74 L155.06 124.74 L156.37 124.46 L156.40 124.45 L157.67 124.17 L157.70 124.16 L158.94 123.88 L158.96 123.87 L160.17 123.58 L160.20 123.58 L161.38 123.29 L161.40 123.28 L162.55 123.00 L162.57 122.99 L163.70 122.70 L163.72 122.70 L164.83 122.41 L164.84 122.40 L165.93 122.11 L165.94 122.11 L167.01 121.82 L167.02 121.81 L168.07 121.53 L168.08 121.52 L169.11 121.24 L169.12 121.23 L170.14 120.95 L170.15 120.94 L171.16 120.66 L172.16 120.37 L173.17 120.09 L174.16 119.81 L175.15 119.54 L176.08 119.28 L176.12 119.27 L177.05 119.01 L177.10 119.00 L178.02 118.76 L178.08 118.74 L178.99 118.51 L179.06 118.49 L179.96 118.26 L180.04 118.24 L180.93 118.03 L181.03 118.00 L181.88 117.81 L181.91 117.80 L181.99 117.78 L182.02 117.78 L182.86 117.59 L182.90 117.59 L182.99 117.57 L183.02 117.56 L183.85 117.39 L183.89 117.38 L183.99 117.36 L184.03 117.35 L184.86 117.19 L184.90 117.19 L185.00 117.17 L185.04 117.16 L185.87 117.01 L185.91 117.01 L186.02 116.99 L186.07 116.98 L186.89 116.85 L186.94 116.84 L187.06 116.82 L187.10 116.81 L187.92 116.70 L187.97 116.69 L188.10 116.67 L188.15 116.67 L188.97 116.56 L189.02 116.55 L189.16 116.54 L189.21 116.53 L189.79 116.47 L190.16 114.73 L190.59 112.41 L190.96 110.09 L191.28 107.75 L191.54 105.41 L191.74 103.06 L191.88 100.71 L191.97 98.36 L192.00 96.00ZM41.21 107.44 L45.59 64.78 L45.59 64.71 L45.61 64.59 L45.62 64.53 L45.67 64.05 L45.69 63.97 L45.71 63.82 L45.72 63.74 L45.79 63.30 L45.80 63.22 L45.82 63.07 L45.84 62.99 L45.92 62.56 L45.93 62.48 L45.96 62.33 L45.98 62.25 L46.07 61.82 L46.09 61.74 L46.12 61.59 L46.14 61.51 L46.24 61.09 L46.26 61.02 L46.30 60.86 L46.32 60.78 L46.43 60.37 L46.45 60.29 L46.50 60.14 L46.52 60.06 L46.64 59.66 L46.67 59.58 L46.72 59.43 L46.74 59.35 L46.87 58.96 L46.90 58.88 L46.96 58.72 L46.98 58.64 L47.12 58.26 L47.15 58.19 L47.21 58.03 L47.24 57.95 L47.39 57.58 L47.42 57.50 L47.49 57.34 L47.52 57.27 L47.68 56.91 L47.71 56.83 L47.79 56.67 L47.82 56.59 L47.98 56.25 L48.02 56.17 L48.10 56.01 L48.14 55.94 L48.31 55.61 L48.35 55.53 L48.43 55.37 L48.48 55.29 L48.65 54.98 L48.69 54.90 L48.79 54.73 L48.83 54.66 L49.01 54.36 L49.06 54.28 L49.16 54.11 L49.21 54.04 L49.38 53.76 L49.44 53.68 L49.55 53.51 L49.60 53.43 L49.78 53.17 L49.83 53.09 L49.95 52.92 L50.01 52.85 L50.19 52.60 L50.25 52.52 L50.38 52.35 L50.44 52.28 L50.62 52.05 L50.68 51.97 L50.82 51.80 L50.88 51.73 L51.06 51.51 L51.13 51.44 L51.28 51.27 L51.34 51.19 L51.52 51.00 L51.59 50.92 L51.75 50.75 L51.83 50.68 L52.00 50.50 L52.07 50.43 L52.25 50.26 L52.32 50.18 L52.49 50.02 L52.57 49.95 L52.76 49.78 L52.84 49.71 L53.00 49.57 L53.08 49.50 L53.28 49.33 L53.37 49.26 L53.52 49.13 L53.61 49.06 L53.82 48.90 L53.91 48.83 L54.06 48.72 L54.16 48.65 L54.38 48.49 L54.48 48.42 L54.62 48.33 L54.72 48.26 L54.96 48.11 L55.06 48.04 L55.19 47.96 L55.29 47.90 L55.55 47.75 L55.65 47.69 L55.77 47.61 L55.88 47.56 L56.15 47.41 L56.26 47.36 L56.38 47.29 L56.49 47.24 L56.77 47.10 L56.88 47.05 L56.99 47.00 L57.11 46.95 L57.40 46.82 L57.52 46.78 L57.62 46.73 L57.74 46.69 L58.05 46.57 L58.17 46.53 L58.27 46.49 L58.39 46.45 L58.71 46.34 L58.83 46.31 L58.93 46.27 L59.06 46.24 L59.38 46.15 L59.51 46.12 L59.61 46.09 L59.74 46.06 L60.07 45.98 L60.19 45.95 L60.31 45.93 L60.43 45.91 L60.77 45.85 L60.90 45.82 L61.01 45.81 L61.14 45.79 L61.48 45.74 L61.61 45.72 L61.74 45.71 L61.86 45.70 L62.21 45.67 L62.33 45.66 L62.47 45.65 L62.60 45.64 L62.94 45.62 L63.07 45.62 L63.37 45.61 L63.44 45.61 L63.60 45.61 L63.67 45.61 L85.82 45.61 L85.86 45.61 L85.98 45.61 L86.02 45.61 L86.14 45.61 L86.22 45.62 L86.45 45.62 L86.56 45.63 L86.63 45.63 L86.87 45.64 L86.97 45.65 L87.04 45.66 L87.28 45.68 L87.36 45.69 L87.45 45.70 L87.59 45.72 L87.93 45.77 L88.45 45.87 L88.96 45.99 L89.38 46.11 L89.88 46.28 L90.28 46.43 L90.77 46.65 L91.14 46.84 L91.61 47.11 L91.95 47.32 L92.40 47.64 L92.70 47.88 L93.12 48.24 L93.39 48.50 L93.78 48.91 L94.01 49.18 L94.36 49.64 L94.55 49.92 L94.86 50.41 L95.02 50.70 L95.27 51.23 L95.39 51.52 L95.60 52.08 L95.68 52.37 L95.82 52.96 L95.88 53.25 L95.95 53.85 L95.98 54.27 L95.99 54.33 L96.02 54.69 L96.09 55.04 L96.18 55.38 L96.32 55.72 L96.48 56.04 L96.67 56.34 L96.89 56.62 L97.14 56.88 L97.41 57.12 L97.70 57.33 L98.02 57.51 L98.34 57.66 L98.68 57.78 L99.03 57.86 L99.39 57.91 L99.74 57.93 L129.51 57.93 L129.55 57.93 L129.65 57.93 L129.69 57.93 L130.15 57.94 L130.24 57.94 L130.46 57.95 L130.54 57.95 L130.87 57.96 L130.96 57.97 L131.18 57.98 L131.27 57.99 L131.57 58.01 L131.66 58.02 L131.89 58.04 L131.98 58.05 L132.24 58.07 L132.34 58.08 L132.58 58.11 L132.67 58.12 L132.90 58.16 L133.00 58.17 L133.25 58.21 L133.34 58.22 L133.54 58.26 L133.64 58.28 L133.89 58.32 L133.99 58.34 L134.16 58.38 L134.26 58.40 L134.52 58.46 L134.62 58.48 L134.76 58.52 L134.86 58.54 L135.13 58.61 L135.23 58.64 L135.34 58.67 L135.44 58.70 L135.71 58.79 L135.82 58.82 L135.90 58.85 L136.01 58.88 L136.28 58.98 L136.38 59.02 L136.45 59.04 L136.55 59.08 L136.83 59.19 L136.93 59.23 L136.98 59.25 L137.08 59.30 L137.35 59.42 L137.46 59.46 L137.49 59.48 L137.59 59.53 L137.86 59.66 L137.97 59.71 L137.98 59.72 L138.09 59.78 L138.35 59.92 L138.45 59.98 L138.46 59.98 L138.57 60.04 L138.82 60.20 L138.92 60.26 L139.02 60.33 L139.27 60.49 L139.38 60.56 L139.47 60.62 L139.70 60.79 L139.81 60.88 L139.89 60.94 L140.12 61.12 L140.22 61.20 L140.30 61.27 L140.52 61.46 L140.61 61.54 L140.70 61.62 L140.90 61.81 L140.99 61.89 L140.99 61.90 L141.07 61.98 L141.26 62.17 L141.34 62.26 L141.35 62.27 L141.43 62.36 L141.61 62.55 L141.69 62.64 L141.70 62.66 L141.77 62.75 L141.94 62.95 L142.01 63.04 L142.03 63.07 L142.10 63.16 L142.25 63.35 L142.32 63.44 L142.35 63.49 L142.41 63.58 L142.55 63.77 L142.61 63.86 L142.65 63.92 L142.71 64.01 L142.83 64.20 L142.89 64.30 L142.93 64.37 L142.99 64.46 L143.10 64.65 L143.15 64.74 L143.20 64.83 L143.25 64.92 L143.35 65.11 L143.40 65.20 L143.45 65.30 L143.50 65.39 L143.59 65.57 L143.63 65.66 L143.69 65.79 L143.73 65.87 L143.81 66.05 L143.85 66.14 L143.91 66.29 L143.95 66.37 L144.02 66.54 L144.06 66.63 L144.12 66.80 L144.15 66.88 L144.22 67.05 L144.25 67.13 L144.31 67.32 L144.34 67.40 L144.40 67.56 L144.42 67.64 L144.49 67.85 L144.52 67.93 L144.56 68.08 L144.59 68.16 L144.65 68.39 L144.68 68.47 L144.72 68.62 L144.74 68.70 L144.80 68.94 L144.82 69.02 L144.86 69.16 L144.88 69.24 L144.94 69.50 L144.95 69.58 L144.98 69.72 L145.00 69.79 L145.06 70.07 L145.07 70.14 L145.10 70.28 L145.11 70.35 L145.17 70.65 L145.18 70.72 L145.20 70.85 L145.21 70.92 L145.26 71.21 L145.27 71.29 L145.29 71.45 L145.30 71.53 L150.77 115.32 L150.81 115.80 L150.80 116.18 L150.75 116.55 L150.66 116.92 L150.54 117.28 L150.38 117.63 L150.18 117.96 L149.96 118.26 L149.70 118.55 L149.42 118.80 L149.11 119.03 L148.78 119.22 L148.43 119.37 L148.07 119.50 L147.61 119.60 L146.45 119.81 L146.37 119.82 L144.19 120.17 L144.11 120.18 L141.93 120.49 L141.84 120.51 L141.73 120.52 L141.61 120.53 L135.81 121.16 L135.36 121.18 L135.00 121.17 L134.63 121.12 L134.28 121.03 L133.93 120.92 L133.60 120.77 L133.29 120.58 L132.99 120.37 L132.72 120.13 L132.47 119.87 L132.24 119.58 L132.05 119.27 L131.89 118.94 L131.75 118.60 L131.66 118.25 L131.58 117.80 L126.75 79.18 L126.69 78.82 L126.59 78.47 L126.46 78.13 L126.30 77.81 L126.11 77.50 L125.89 77.21 L125.64 76.95 L125.37 76.71 L125.08 76.49 L124.76 76.31 L124.43 76.16 L124.09 76.04 L123.74 75.95 L123.38 75.90 L123.02 75.88 L96.06 75.88 L95.94 75.88 L95.59 75.87 L95.46 75.87 L94.70 75.83 L94.45 75.82 L93.76 75.75 L93.50 75.72 L92.82 75.63 L92.56 75.59 L91.88 75.46 L91.63 75.41 L90.96 75.25 L90.71 75.19 L90.05 75.00 L89.80 74.93 L89.15 74.71 L88.91 74.63 L88.27 74.38 L88.03 74.28 L87.41 74.01 L87.17 73.90 L86.57 73.60 L86.34 73.48 L85.75 73.16 L85.52 73.02 L84.96 72.67 L84.74 72.53 L84.20 72.15 L83.98 72.00 L83.46 71.60 L83.24 71.43 L82.75 71.02 L82.54 70.83 L82.07 70.40 L81.87 70.21 L81.43 69.75 L81.24 69.55 L80.82 69.08 L80.64 68.86 L80.25 68.37 L80.08 68.15 L79.72 67.65 L79.56 67.41 L79.23 66.90 L79.08 66.65 L78.77 66.12 L78.63 65.87 L78.50 65.61 L78.31 65.29 L78.10 64.98 L77.85 64.70 L77.57 64.44 L77.27 64.22 L76.95 64.02 L76.61 63.86 L76.26 63.73 L75.90 63.64 L75.53 63.58 L75.15 63.56 L68.57 63.56 L68.20 63.58 L67.84 63.63 L67.48 63.72 L67.13 63.85 L66.80 64.00 L66.48 64.19 L66.19 64.41 L65.92 64.66 L65.67 64.93 L65.45 65.22 L65.26 65.54 L65.10 65.87 L64.97 66.22 L64.88 66.57 L64.83 66.94 L60.48 109.37 L60.41 109.83 L60.32 110.18 L60.19 110.52 L60.04 110.85 L59.85 111.17 L59.63 111.46 L59.39 111.73 L59.12 111.98 L58.82 112.20 L58.51 112.39 L58.18 112.54 L57.84 112.67 L57.49 112.76 L57.12 112.82 L56.76 112.84 L56.30 112.82 L50.56 112.31 L50.32 112.29 L49.17 112.14 L49.16 112.13 L49.11 112.13 L49.10 112.13 L48.93 112.11 L48.91 112.10 L48.87 112.10 L48.85 112.10 L46.90 111.88 L46.87 111.87 L46.66 111.85 L46.63 111.85 L44.72 111.67 L44.72 111.67 L44.25 111.60 L43.89 111.52 L43.54 111.39 L43.20 111.24 L42.88 111.05 L42.58 110.83 L42.30 110.58 L42.05 110.31 L41.83 110.01 L41.63 109.69 L41.47 109.35 L41.35 109.00 L41.26 108.64 L41.20 108.27 L41.19 107.90ZM10.25 139.16 L11.34 141.25 L12.47 143.32 L13.66 145.35 L14.89 147.36 L16.18 149.33 L17.51 151.28 L18.89 153.19 L20.32 155.06 L21.79 156.90 L23.31 158.70 L24.87 160.47 L26.47 162.20 L28.12 163.88 L29.80 165.53 L31.53 167.13 L33.30 168.69 L35.10 170.21 L36.94 171.68 L38.81 173.11 L40.72 174.49 L42.67 175.82 L44.64 177.11 L46.65 178.34 L48.68 179.53 L50.75 180.66 L52.84 181.75 L54.95 182.78 L57.10 183.76 L59.26 184.69 L61.45 185.57 L63.66 186.39 L65.89 187.15 L68.13 187.87 L70.40 188.52 L72.67 189.12 L74.97 189.67 L77.27 190.16 L79.59 190.59 L81.91 190.96 L84.25 191.28 L86.59 191.54 L88.94 191.74 L91.29 191.88 L93.64 191.97 L96.00 192.00 L98.36 191.97 L100.71 191.88 L103.06 191.74 L105.41 191.54 L107.75 191.28 L110.09 190.96 L112.41 190.59 L114.73 190.16 L117.03 189.67 L119.33 189.12 L121.60 188.52 L123.87 187.87 L126.11 187.15 L128.34 186.39 L130.55 185.57 L132.74 184.69 L134.90 183.76 L137.05 182.78 L139.16 181.75 L141.25 180.66 L143.32 179.53 L145.35 178.34 L147.36 177.11 L149.33 175.82 L151.28 174.49 L153.19 173.11 L155.06 171.68 L156.90 170.21 L158.70 168.69 L160.47 167.13 L162.20 165.53 L163.88 163.88 L165.53 162.20 L167.13 160.47 L168.69 158.70 L170.21 156.90 L171.68 155.06 L173.11 153.19 L174.49 151.28 L175.82 149.33 L177.11 147.36 L178.34 145.35 L179.53 143.32 L180.66 141.25 L181.75 139.16 L182.78 137.05 L183.24 136.04 L182.46 136.25 L182.44 136.26 L181.58 136.49 L181.57 136.49 L180.68 136.74 L180.67 136.74 L179.75 137.00 L179.75 137.00 L178.80 137.26 L178.80 137.27 L177.82 137.54 L176.81 137.83 L175.77 138.12 L174.70 138.42 L173.60 138.73 L172.47 139.04 L171.35 139.34 L171.31 139.36 L170.16 139.66 L170.12 139.68 L168.94 139.98 L168.89 140.00 L167.68 140.31 L167.63 140.32 L166.39 140.63 L166.33 140.64 L165.06 140.95 L164.99 140.97 L163.69 141.28 L163.62 141.29 L162.29 141.60 L162.21 141.62 L160.84 141.92 L160.77 141.94 L159.35 142.24 L159.28 142.26 L157.83 142.56 L157.75 142.57 L156.26 142.87 L156.19 142.88 L153.71 143.36 L153.66 143.37 L153.54 143.39 L153.50 143.40 L151.02 143.83 L150.98 143.84 L150.87 143.86 L150.82 143.86 L148.35 144.26 L148.30 144.27 L148.19 144.28 L148.15 144.29 L145.67 144.65 L145.63 144.65 L145.52 144.67 L145.48 144.67 L143.00 144.99 L142.96 145.00 L142.85 145.01 L142.81 145.01 L140.34 145.29 L140.30 145.30 L140.19 145.31 L140.15 145.31 L137.68 145.56 L137.64 145.56 L137.53 145.57 L137.49 145.58 L135.03 145.79 L134.99 145.79 L134.88 145.80 L134.84 145.80 L132.38 145.98 L132.34 145.98 L132.24 145.98 L132.20 145.99 L129.74 146.13 L129.71 146.13 L129.60 146.13 L129.57 146.14 L127.11 146.24 L127.08 146.25 L126.98 146.25 L126.94 146.25 L124.49 146.33 L124.46 146.33 L124.36 146.33 L124.32 146.33 L121.88 146.37 L121.84 146.37 L121.75 146.38 L121.71 146.38 L119.27 146.39 L119.24 146.39 L119.15 146.39 L119.11 146.39 L116.68 146.37 L116.65 146.37 L116.56 146.37 L116.52 146.37 L114.10 146.33 L114.07 146.32 L113.98 146.32 L113.94 146.32 L111.53 146.25 L111.50 146.25 L111.41 146.24 L111.38 146.24 L108.97 146.14 L108.94 146.14 L108.85 146.14 L108.82 146.13 L106.42 146.01 L106.39 146.01 L106.31 146.00 L106.28 146.00 L103.89 145.85 L103.86 145.84 L103.77 145.84 L103.74 145.84 L101.36 145.66 L101.34 145.65 L101.26 145.65 L101.23 145.65 L98.86 145.44 L98.83 145.44 L98.75 145.43 L98.72 145.43 L96.33 145.20 L96.23 145.19 L93.85 144.94 L93.75 144.93 L91.39 144.66 L91.29 144.65 L88.95 144.35 L88.85 144.34 L86.52 144.03 L86.42 144.01 L84.10 143.68 L84.01 143.67 L81.71 143.31 L81.62 143.30 L79.33 142.93 L79.24 142.92 L76.97 142.53 L76.89 142.52 L74.63 142.11 L74.55 142.10 L72.30 141.68 L72.23 141.67 L70.00 141.24 L69.93 141.22 L67.72 140.78 L67.65 140.76 L65.46 140.30 L65.39 140.29 L63.22 139.82 L63.15 139.80 L61.00 139.32 L60.93 139.31 L58.80 138.82 L58.74 138.80 L56.68 138.31 L56.65 138.31 L54.72 137.87 L54.65 137.85 L52.86 137.48 L52.79 137.46 L51.03 137.13 L50.96 137.12 L49.22 136.82 L49.16 136.81 L47.45 136.56 L47.38 136.55 L45.70 136.32 L45.63 136.32 L43.97 136.13 L43.91 136.12 L42.27 135.97 L42.21 135.96 L40.60 135.84 L40.53 135.83 L38.95 135.74 L38.89 135.73 L37.32 135.67 L37.26 135.66 L35.72 135.62 L35.66 135.62 L34.13 135.60 L34.08 135.60 L32.57 135.60 L32.52 135.61 L31.03 135.63 L30.98 135.63 L29.52 135.68 L29.47 135.68 L28.02 135.74 L27.97 135.74 L26.54 135.82 L26.49 135.82 L25.08 135.92 L25.04 135.92 L23.63 136.03 L23.60 136.03 L22.21 136.15 L22.18 136.16 L20.80 136.29 L20.77 136.29 L19.41 136.43 L19.39 136.44 L18.04 136.58 L18.02 136.59 L16.68 136.74 L16.66 136.74 L15.33 136.90 L15.32 136.91 L14.00 137.07 L14.00 137.07 L12.68 137.23 L11.37 137.40 L10.06 137.56 L9.50 137.63Z';
  var WORDMARK_VIEWBOX = '4 -69 338 70.66';
  var WORDMARK = 'M81.66 -56.05 L81.99 -56.10 L82.31 -56.16 L82.61 -56.23 L82.93 -56.33 L83.20 -56.42 L83.52 -56.55 L83.77 -56.67 L84.08 -56.84 L84.32 -56.99 L84.60 -57.18 L84.85 -57.37 L85.09 -57.58 L85.35 -57.81 L85.56 -58.03 L85.80 -58.29 L85.99 -58.53 L86.18 -58.79 L86.36 -59.06 L86.52 -59.32 L86.67 -59.61 L86.79 -59.87 L86.92 -60.18 L87.01 -60.45 L87.11 -60.77 L87.18 -61.06 L87.24 -61.37 L87.28 -61.69 L87.31 -62.00 L87.33 -62.35 L87.33 -62.65 L87.31 -63.02 L87.28 -63.33 L87.24 -63.66 L87.18 -63.98 L87.10 -64.27 L87.01 -64.60 L86.91 -64.87 L86.78 -65.19 L86.66 -65.44 L86.49 -65.74 L86.34 -65.99 L86.15 -66.27 L85.96 -66.51 L85.76 -66.76 L85.52 -67.02 L85.30 -67.23 L85.04 -67.46 L84.80 -67.66 L84.54 -67.85 L84.27 -68.03 L84.02 -68.18 L83.72 -68.34 L83.46 -68.46 L83.15 -68.59 L82.89 -68.68 L82.57 -68.78 L82.28 -68.84 L81.96 -68.91 L81.64 -68.95 L81.33 -68.98 L80.98 -68.99 L80.69 -68.99 L80.31 -68.98 L80.01 -68.95 L79.68 -68.90 L79.35 -68.84 L79.06 -68.77 L78.73 -68.67 L78.47 -68.58 L78.15 -68.45 L77.89 -68.33 L77.59 -68.16 L77.34 -68.01 L77.07 -67.82 L76.82 -67.63 L76.57 -67.42 L76.32 -67.19 L76.11 -66.97 L75.87 -66.71 L75.68 -66.47 L75.48 -66.21 L75.31 -65.94 L75.15 -65.68 L75.00 -65.39 L74.87 -65.13 L74.75 -64.82 L74.65 -64.55 L74.56 -64.23 L74.49 -63.94 L74.43 -63.63 L74.38 -63.31 L74.36 -63.00 L74.34 -62.65 L74.34 -62.35 L74.36 -61.98 L74.38 -61.67 L74.43 -61.34 L74.49 -61.02 L74.56 -60.73 L74.66 -60.40 L74.75 -60.13 L74.89 -59.81 L75.01 -59.56 L75.17 -59.26 L75.32 -59.01 L75.51 -58.73 L75.70 -58.49 L75.91 -58.24 L76.15 -57.98 L76.36 -57.77 L76.63 -57.54 L76.86 -57.34 L77.13 -57.15 L77.39 -56.97 L77.65 -56.82 L77.94 -56.66 L78.20 -56.54 L78.51 -56.41 L78.78 -56.32 L79.10 -56.22 L79.39 -56.16 L79.71 -56.09 L80.03 -56.05 L80.33 -56.02 L80.69 -56.01 L80.98 -56.01 L81.35 -56.02ZM40.21 1.12 L41.98 1.00 L42.13 0.99 L43.84 0.79 L44.00 0.77 L45.65 0.50 L45.81 0.47 L47.40 0.13 L47.57 0.09 L49.09 -0.33 L49.27 -0.39 L50.74 -0.88 L50.91 -0.94 L52.33 -1.51 L52.50 -1.58 L53.86 -2.21 L54.03 -2.30 L55.31 -3.00 L55.49 -3.10 L56.70 -3.85 L56.87 -3.97 L58.02 -4.78 L58.19 -4.91 L59.27 -5.79 L59.43 -5.93 L60.45 -6.87 L60.60 -7.02 L61.56 -8.02 L61.70 -8.18 L62.60 -9.25 L62.73 -9.42 L63.56 -10.55 L63.68 -10.73 L64.44 -11.91 L64.55 -12.09 L65.23 -13.33 L65.32 -13.52 L65.94 -14.82 L66.02 -15.01 L66.56 -16.38 L66.62 -16.56 L67.09 -17.99 L67.14 -18.18 L67.27 -18.67 L67.34 -19.02 L67.36 -19.31 L67.34 -19.59 L67.28 -19.87 L67.19 -20.15 L67.06 -20.40 L66.90 -20.64 L66.71 -20.86 L66.50 -21.04 L66.26 -21.20 L66.00 -21.33 L65.73 -21.42 L65.45 -21.48 L65.09 -21.50 L57.79 -21.50 L57.45 -21.48 L57.18 -21.43 L56.92 -21.34 L56.67 -21.23 L56.44 -21.08 L56.23 -20.91 L56.04 -20.71 L55.87 -20.49 L55.74 -20.26 L55.61 -19.94 L55.23 -18.80 L55.15 -18.61 L54.67 -17.53 L54.57 -17.34 L54.00 -16.34 L53.88 -16.15 L53.22 -15.22 L53.08 -15.05 L52.33 -14.18 L52.18 -14.03 L51.32 -13.23 L51.16 -13.09 L50.20 -12.35 L50.04 -12.24 L48.99 -11.57 L48.82 -11.48 L47.70 -10.89 L47.52 -10.82 L46.32 -10.32 L46.15 -10.26 L44.86 -9.85 L44.70 -9.80 L43.32 -9.48 L43.17 -9.45 L41.71 -9.22 L41.56 -9.20 L40.01 -9.06 L39.87 -9.05 L38.24 -9.00 L38.09 -9.00 L35.71 -9.10 L35.52 -9.11 L33.30 -9.40 L33.09 -9.43 L31.03 -9.90 L30.81 -9.96 L28.89 -10.61 L28.67 -10.70 L26.90 -11.52 L26.68 -11.64 L25.03 -12.64 L24.83 -12.78 L23.30 -13.96 L23.12 -14.13 L21.71 -15.50 L21.55 -15.68 L20.28 -17.21 L20.14 -17.41 L19.05 -19.08 L18.93 -19.29 L17.99 -21.11 L17.90 -21.32 L17.13 -23.30 L17.07 -23.50 L16.46 -25.64 L16.41 -25.83 L15.98 -28.14 L15.95 -28.31 L15.69 -30.79 L15.68 -30.95 L15.59 -33.59 L15.59 -33.74 L15.68 -36.38 L15.69 -36.54 L15.95 -39.02 L15.98 -39.20 L16.41 -41.50 L16.46 -41.69 L17.07 -43.84 L17.13 -44.04 L17.90 -46.02 L17.99 -46.22 L18.93 -48.05 L19.05 -48.25 L20.14 -49.93 L20.29 -50.12 L21.55 -51.66 L21.71 -51.83 L23.12 -53.21 L23.30 -53.37 L24.83 -54.55 L25.03 -54.70 L26.68 -55.70 L26.90 -55.81 L28.67 -56.64 L28.90 -56.73 L30.81 -57.37 L31.03 -57.43 L33.09 -57.90 L33.30 -57.94 L35.52 -58.22 L35.71 -58.23 L38.09 -58.33 L38.24 -58.33 L39.87 -58.28 L40.01 -58.28 L41.56 -58.14 L41.70 -58.12 L43.17 -57.89 L43.32 -57.86 L44.70 -57.54 L44.86 -57.50 L46.15 -57.09 L46.32 -57.03 L47.52 -56.54 L47.70 -56.46 L48.82 -55.89 L48.99 -55.79 L50.04 -55.14 L50.21 -55.02 L51.16 -54.29 L51.33 -54.15 L52.18 -53.36 L52.33 -53.20 L53.08 -52.34 L53.22 -52.17 L53.88 -51.24 L54.00 -51.05 L54.57 -50.04 L54.67 -49.85 L55.15 -48.76 L55.23 -48.56 L55.62 -47.40 L55.74 -47.08 L55.88 -46.84 L56.04 -46.62 L56.23 -46.43 L56.44 -46.25 L56.67 -46.11 L56.92 -45.99 L57.18 -45.91 L57.45 -45.85 L57.79 -45.83 L65.10 -45.83 L65.46 -45.86 L65.74 -45.91 L66.01 -46.00 L66.27 -46.13 L66.50 -46.29 L66.72 -46.48 L66.91 -46.69 L67.07 -46.93 L67.20 -47.18 L67.29 -47.46 L67.35 -47.74 L67.37 -48.02 L67.35 -48.31 L67.28 -48.66 L67.14 -49.19 L67.09 -49.38 L66.62 -50.81 L66.56 -51.00 L66.02 -52.37 L65.93 -52.56 L65.33 -53.86 L65.23 -54.06 L64.55 -55.29 L64.44 -55.48 L63.68 -56.65 L63.56 -56.84 L62.73 -57.96 L62.60 -58.12 L61.70 -59.19 L61.56 -59.34 L60.60 -60.34 L60.45 -60.49 L59.43 -61.42 L59.27 -61.56 L58.18 -62.44 L58.02 -62.56 L56.87 -63.37 L56.70 -63.49 L55.48 -64.24 L55.31 -64.34 L54.03 -65.03 L53.86 -65.12 L52.50 -65.75 L52.33 -65.83 L50.91 -66.39 L50.74 -66.46 L49.27 -66.95 L49.09 -67.00 L47.57 -67.42 L47.40 -67.46 L45.81 -67.80 L45.65 -67.84 L44.00 -68.11 L43.84 -68.13 L42.13 -68.32 L41.98 -68.34 L40.21 -68.45 L40.07 -68.46 L38.25 -68.50 L38.09 -68.50 L35.72 -68.44 L35.53 -68.43 L33.26 -68.24 L33.07 -68.22 L30.89 -67.91 L30.69 -67.88 L28.60 -67.45 L28.40 -67.40 L26.40 -66.85 L26.19 -66.79 L24.27 -66.12 L24.06 -66.04 L22.23 -65.26 L22.02 -65.16 L20.27 -64.26 L20.07 -64.15 L18.40 -63.14 L18.21 -63.01 L16.65 -61.91 L16.46 -61.77 L15.00 -60.57 L14.82 -60.42 L13.45 -59.12 L13.28 -58.95 L12.01 -57.56 L11.86 -57.38 L10.68 -55.89 L10.55 -55.71 L9.46 -54.11 L9.34 -53.92 L8.35 -52.22 L8.24 -52.02 L7.36 -50.24 L7.26 -50.03 L6.49 -48.15 L6.42 -47.94 L5.76 -45.98 L5.70 -45.77 L5.16 -43.71 L5.12 -43.51 L4.69 -41.36 L4.66 -41.17 L4.36 -38.91 L4.34 -38.73 L4.16 -36.38 L4.15 -36.20 L4.09 -33.75 L4.09 -33.58 L4.15 -31.17 L4.16 -31.00 L4.34 -28.67 L4.36 -28.49 L4.66 -26.26 L4.69 -26.06 L5.12 -23.92 L5.16 -23.72 L5.70 -21.67 L5.76 -21.47 L6.42 -19.50 L6.49 -19.29 L7.26 -17.41 L7.35 -17.20 L8.24 -15.39 L8.35 -15.19 L9.34 -13.48 L9.46 -13.28 L10.55 -11.68 L10.68 -11.49 L11.86 -9.98 L12.01 -9.80 L13.28 -8.40 L13.45 -8.23 L14.82 -6.93 L15.00 -6.77 L16.46 -5.57 L16.65 -5.43 L18.21 -4.32 L18.40 -4.19 L20.07 -3.19 L20.27 -3.07 L22.02 -2.17 L22.23 -2.07 L24.06 -1.29 L24.27 -1.21 L26.19 -0.55 L26.40 -0.48 L28.40 0.07 L28.60 0.12 L30.69 0.54 L30.89 0.58 L33.07 0.88 L33.26 0.91 L35.53 1.09 L35.72 1.10 L38.09 1.16 L38.25 1.16 L40.07 1.13ZM220.56 -41.00 L220.82 -40.87 L221.06 -40.71 L221.27 -40.52 L221.46 -40.31 L221.62 -40.07 L221.75 -39.81 L221.84 -39.54 L221.90 -39.25 L221.92 -38.97 L221.92 -9.47 L221.92 -9.36 L221.95 -8.39 L221.97 -8.14 L222.06 -7.33 L222.10 -7.05 L222.24 -6.35 L222.32 -6.04 L222.50 -5.44 L222.62 -5.11 L222.84 -4.60 L223.00 -4.26 L223.25 -3.83 L223.47 -3.49 L223.74 -3.12 L224.01 -2.80 L224.32 -2.48 L224.61 -2.21 L224.98 -1.90 L225.28 -1.69 L225.71 -1.41 L226.02 -1.23 L226.50 -0.99 L226.81 -0.85 L227.36 -0.64 L227.66 -0.54 L228.29 -0.37 L228.57 -0.30 L229.29 -0.17 L229.55 -0.13 L230.35 -0.05 L230.59 -0.03 L231.53 -0.00 L231.64 0.00 L244.56 0.00 L244.92 -0.02 L245.20 -0.08 L245.47 -0.17 L245.73 -0.30 L245.97 -0.46 L246.19 -0.65 L246.37 -0.86 L246.53 -1.10 L246.66 -1.36 L246.75 -1.63 L246.81 -1.91 L246.83 -2.27 L246.83 -6.64 L246.81 -7.00 L246.75 -7.28 L246.66 -7.56 L246.53 -7.81 L246.37 -8.05 L246.19 -8.27 L245.97 -8.46 L245.73 -8.62 L245.47 -8.74 L245.20 -8.84 L244.92 -8.89 L244.56 -8.92 L235.45 -8.92 L235.16 -8.94 L234.88 -8.99 L234.61 -9.08 L234.35 -9.21 L234.11 -9.37 L233.89 -9.56 L233.70 -9.78 L233.54 -10.02 L233.42 -10.27 L233.32 -10.55 L233.27 -10.83 L233.25 -11.12 L233.25 -38.97 L233.27 -39.25 L233.32 -39.54 L233.42 -39.81 L233.54 -40.07 L233.70 -40.31 L233.89 -40.52 L234.11 -40.71 L234.35 -40.87 L234.61 -41.00 L234.88 -41.09 L235.16 -41.15 L235.45 -41.17 L243.31 -41.17 L243.67 -41.19 L243.95 -41.25 L244.22 -41.34 L244.48 -41.47 L244.72 -41.63 L244.94 -41.81 L245.12 -42.03 L245.28 -42.27 L245.41 -42.53 L245.50 -42.80 L245.56 -43.08 L245.58 -43.44 L245.58 -47.73 L245.56 -48.09 L245.50 -48.37 L245.41 -48.64 L245.28 -48.90 L245.12 -49.14 L244.94 -49.35 L244.72 -49.54 L244.48 -49.70 L244.22 -49.83 L243.95 -49.92 L243.67 -49.98 L243.31 -50.00 L235.37 -50.00 L235.08 -50.02 L234.80 -50.07 L234.52 -50.17 L234.27 -50.29 L234.03 -50.45 L233.81 -50.64 L233.62 -50.86 L233.46 -51.10 L233.33 -51.36 L233.24 -51.63 L233.19 -51.91 L233.17 -52.20 L233.17 -62.73 L233.14 -63.09 L233.09 -63.37 L232.99 -63.64 L232.87 -63.90 L232.71 -64.14 L232.52 -64.35 L232.30 -64.54 L232.06 -64.70 L231.81 -64.83 L231.53 -64.92 L231.25 -64.98 L230.89 -65.00 L224.27 -65.00 L223.91 -64.98 L223.63 -64.92 L223.36 -64.83 L223.10 -64.70 L222.86 -64.54 L222.65 -64.35 L222.46 -64.14 L222.30 -63.90 L222.17 -63.64 L222.08 -63.37 L222.02 -63.09 L222.00 -62.73 L222.00 -52.20 L221.98 -51.91 L221.93 -51.63 L221.83 -51.36 L221.71 -51.10 L221.55 -50.86 L221.36 -50.64 L221.14 -50.45 L220.90 -50.29 L220.64 -50.17 L220.37 -50.07 L220.09 -50.02 L219.80 -50.00 L215.19 -50.00 L214.83 -49.98 L214.55 -49.92 L214.28 -49.83 L214.02 -49.70 L213.78 -49.54 L213.56 -49.35 L213.38 -49.14 L213.22 -48.90 L213.09 -48.64 L213.00 -48.37 L212.94 -48.09 L212.92 -47.73 L212.92 -43.44 L212.94 -43.08 L213.00 -42.80 L213.09 -42.53 L213.22 -42.27 L213.38 -42.03 L213.56 -41.81 L213.78 -41.63 L214.02 -41.47 L214.28 -41.34 L214.55 -41.25 L214.83 -41.19 L215.19 -41.17 L219.72 -41.17 L220.00 -41.15 L220.29 -41.09ZM99.73 -38.42 L99.98 -38.29 L100.22 -38.13 L100.44 -37.94 L100.63 -37.72 L100.79 -37.48 L100.92 -37.23 L101.01 -36.95 L101.06 -36.67 L101.08 -36.38 L101.08 -2.27 L101.11 -1.91 L101.16 -1.63 L101.26 -1.36 L101.38 -1.10 L101.54 -0.86 L101.73 -0.65 L101.95 -0.46 L102.19 -0.30 L102.44 -0.17 L102.72 -0.08 L103.00 -0.02 L103.36 0.00 L110.14 0.00 L110.50 -0.02 L110.78 -0.08 L111.06 -0.17 L111.31 -0.30 L111.55 -0.46 L111.77 -0.65 L111.96 -0.86 L112.12 -1.10 L112.24 -1.36 L112.34 -1.63 L112.39 -1.91 L112.42 -2.27 L112.42 -28.21 L112.42 -28.29 L112.47 -29.66 L112.48 -29.83 L112.61 -31.06 L112.64 -31.24 L112.87 -32.36 L112.92 -32.56 L113.22 -33.58 L113.29 -33.79 L113.67 -34.71 L113.78 -34.93 L114.23 -35.75 L114.37 -35.96 L114.89 -36.70 L115.06 -36.91 L115.66 -37.57 L115.85 -37.75 L116.53 -38.34 L116.74 -38.50 L117.51 -39.02 L117.72 -39.15 L118.58 -39.59 L118.79 -39.69 L119.75 -40.06 L119.96 -40.13 L121.03 -40.43 L121.22 -40.48 L122.40 -40.70 L122.57 -40.72 L123.87 -40.86 L124.02 -40.87 L125.43 -40.91 L125.57 -40.91 L126.98 -40.87 L127.13 -40.86 L128.43 -40.72 L128.60 -40.70 L129.78 -40.48 L129.97 -40.43 L131.03 -40.13 L131.24 -40.06 L132.19 -39.69 L132.41 -39.59 L133.25 -39.15 L133.47 -39.02 L134.23 -38.50 L134.44 -38.34 L135.11 -37.75 L135.30 -37.57 L135.89 -36.91 L136.06 -36.70 L136.58 -35.96 L136.71 -35.75 L137.16 -34.93 L137.26 -34.71 L137.63 -33.79 L137.71 -33.58 L138.01 -32.56 L138.06 -32.36 L138.28 -31.24 L138.30 -31.06 L138.44 -29.83 L138.45 -29.66 L138.50 -28.29 L138.50 -28.21 L138.50 -2.27 L138.52 -1.91 L138.58 -1.63 L138.67 -1.36 L138.80 -1.10 L138.96 -0.86 L139.15 -0.65 L139.36 -0.46 L139.60 -0.30 L139.86 -0.17 L140.13 -0.08 L140.41 -0.02 L140.77 0.00 L147.56 0.00 L147.92 -0.02 L148.20 -0.08 L148.47 -0.17 L148.73 -0.30 L148.97 -0.46 L149.19 -0.65 L149.37 -0.86 L149.53 -1.10 L149.66 -1.36 L149.75 -1.63 L149.81 -1.91 L149.83 -2.27 L149.83 -30.19 L149.83 -30.31 L149.75 -32.41 L149.73 -32.68 L149.50 -34.57 L149.45 -34.87 L149.08 -36.62 L148.99 -36.93 L148.48 -38.56 L148.36 -38.87 L147.71 -40.38 L147.55 -40.69 L146.76 -42.09 L146.56 -42.39 L145.63 -43.68 L145.41 -43.96 L144.33 -45.16 L144.07 -45.41 L142.87 -46.49 L142.58 -46.72 L141.27 -47.65 L140.96 -47.84 L139.53 -48.63 L139.21 -48.79 L137.64 -49.45 L137.33 -49.56 L135.62 -50.08 L135.32 -50.16 L133.45 -50.54 L133.17 -50.58 L131.14 -50.81 L130.89 -50.83 L128.68 -50.91 L128.49 -50.91 L127.11 -50.88 L126.95 -50.88 L125.62 -50.78 L125.45 -50.76 L124.19 -50.61 L124.01 -50.58 L122.82 -50.36 L122.62 -50.32 L121.50 -50.05 L121.30 -49.99 L120.24 -49.66 L120.04 -49.59 L119.04 -49.20 L118.83 -49.11 L117.89 -48.67 L117.69 -48.57 L116.80 -48.07 L116.61 -47.96 L115.77 -47.42 L115.59 -47.29 L114.79 -46.70 L114.61 -46.56 L113.87 -45.92 L113.70 -45.76 L113.00 -45.07 L112.84 -44.91 L112.19 -44.17 L112.04 -44.00 L111.43 -43.20 L111.28 -43.00 L111.28 -43.00 L111.13 -42.81 L110.91 -42.60 L110.66 -42.42 L110.39 -42.27 L110.10 -42.17 L109.80 -42.10 L109.50 -42.08 L109.37 -42.08 L109.08 -42.10 L108.80 -42.16 L108.52 -42.25 L108.27 -42.38 L108.03 -42.54 L107.81 -42.73 L107.62 -42.94 L107.46 -43.18 L107.33 -43.44 L107.24 -43.71 L107.19 -44.00 L107.17 -44.28 L107.17 -47.73 L107.14 -48.09 L107.09 -48.37 L106.99 -48.64 L106.87 -48.90 L106.71 -49.14 L106.52 -49.35 L106.30 -49.54 L106.06 -49.70 L105.81 -49.83 L105.53 -49.92 L105.25 -49.98 L104.89 -50.00 L97.61 -50.00 L97.25 -49.98 L96.97 -49.92 L96.69 -49.83 L96.44 -49.70 L96.20 -49.54 L95.98 -49.35 L95.79 -49.14 L95.63 -48.90 L95.51 -48.64 L95.41 -48.37 L95.36 -48.09 L95.33 -47.73 L95.33 -40.86 L95.36 -40.50 L95.41 -40.22 L95.51 -39.94 L95.63 -39.69 L95.79 -39.45 L95.98 -39.23 L96.20 -39.04 L96.44 -38.88 L96.69 -38.76 L96.97 -38.66 L97.25 -38.61 L97.61 -38.58 L98.88 -38.58 L99.17 -38.56 L99.45 -38.51ZM256.31 -38.42 L256.57 -38.29 L256.81 -38.13 L257.02 -37.94 L257.21 -37.72 L257.37 -37.48 L257.50 -37.23 L257.59 -36.95 L257.65 -36.67 L257.67 -36.38 L257.67 -2.27 L257.69 -1.91 L257.75 -1.63 L257.84 -1.36 L257.97 -1.10 L258.13 -0.86 L258.31 -0.65 L258.53 -0.46 L258.77 -0.30 L259.03 -0.17 L259.30 -0.08 L259.58 -0.02 L259.94 0.00 L266.56 0.00 L266.92 -0.02 L267.20 -0.08 L267.47 -0.17 L267.73 -0.30 L267.97 -0.46 L268.19 -0.65 L268.37 -0.86 L268.53 -1.10 L268.66 -1.36 L268.75 -1.63 L268.81 -1.91 L268.83 -2.27 L268.83 -25.71 L268.83 -25.79 L268.89 -27.33 L268.90 -27.50 L269.05 -28.91 L269.08 -29.08 L269.33 -30.39 L269.37 -30.58 L269.71 -31.80 L269.78 -31.99 L270.21 -33.12 L270.30 -33.31 L270.82 -34.35 L270.93 -34.55 L271.55 -35.51 L271.68 -35.69 L272.38 -36.57 L272.55 -36.75 L273.32 -37.53 L273.53 -37.71 L274.38 -38.37 L274.60 -38.52 L275.55 -39.09 L275.78 -39.21 L276.84 -39.68 L277.06 -39.77 L278.23 -40.14 L278.45 -40.20 L279.74 -40.47 L279.94 -40.51 L281.36 -40.68 L281.54 -40.69 L283.13 -40.75 L283.21 -40.75 L285.56 -40.75 L285.92 -40.77 L286.20 -40.83 L286.47 -40.92 L286.73 -41.05 L286.97 -41.21 L287.19 -41.40 L287.37 -41.61 L287.53 -41.85 L287.66 -42.11 L287.75 -42.38 L287.81 -42.66 L287.83 -43.02 L287.83 -48.23 L287.81 -48.59 L287.75 -48.87 L287.66 -49.14 L287.53 -49.40 L287.37 -49.64 L287.19 -49.85 L286.97 -50.04 L286.73 -50.20 L286.47 -50.33 L286.20 -50.42 L285.92 -50.48 L285.56 -50.50 L283.71 -50.50 L283.62 -50.50 L282.37 -50.46 L282.17 -50.45 L281.02 -50.35 L280.81 -50.32 L279.71 -50.15 L279.49 -50.11 L278.43 -49.88 L278.22 -49.82 L277.20 -49.52 L276.98 -49.45 L276.00 -49.09 L275.79 -49.00 L274.85 -48.57 L274.64 -48.47 L273.73 -47.98 L273.52 -47.85 L272.68 -47.31 L272.46 -47.15 L271.70 -46.56 L271.48 -46.39 L270.78 -45.75 L270.58 -45.55 L269.94 -44.85 L269.76 -44.64 L269.17 -43.88 L269.01 -43.66 L268.47 -42.84 L268.34 -42.61 L267.88 -41.78 L267.73 -41.54 L267.54 -41.31 L267.32 -41.12 L267.09 -40.95 L266.83 -40.82 L266.55 -40.72 L266.27 -40.66 L265.98 -40.64 L265.69 -40.65 L265.41 -40.70 L265.13 -40.79 L264.87 -40.92 L264.63 -41.08 L264.41 -41.27 L264.21 -41.49 L264.05 -41.73 L263.92 -41.99 L263.83 -42.26 L263.77 -42.55 L263.75 -42.84 L263.75 -47.73 L263.73 -48.09 L263.67 -48.37 L263.58 -48.64 L263.45 -48.90 L263.29 -49.14 L263.10 -49.35 L262.89 -49.54 L262.65 -49.70 L262.39 -49.83 L262.12 -49.92 L261.84 -49.98 L261.48 -50.00 L254.19 -50.00 L253.83 -49.98 L253.55 -49.92 L253.28 -49.83 L253.02 -49.70 L252.78 -49.54 L252.56 -49.35 L252.38 -49.14 L252.22 -48.90 L252.09 -48.64 L252.00 -48.37 L251.94 -48.09 L251.92 -47.73 L251.92 -40.86 L251.94 -40.50 L252.00 -40.22 L252.09 -39.94 L252.22 -39.69 L252.38 -39.45 L252.56 -39.23 L252.78 -39.04 L253.02 -38.88 L253.28 -38.76 L253.55 -38.66 L253.83 -38.61 L254.19 -38.58 L255.47 -38.58 L255.75 -38.56 L256.04 -38.51ZM159.40 -36.91 L159.45 -36.62 L159.53 -36.34 L159.66 -36.07 L159.81 -35.82 L160.00 -35.60 L160.22 -35.40 L160.46 -35.23 L160.73 -35.10 L161.00 -35.00 L161.29 -34.94 L161.66 -34.92 L168.48 -34.92 L168.85 -34.94 L169.14 -35.00 L169.42 -35.10 L169.68 -35.23 L169.92 -35.40 L170.14 -35.61 L170.33 -35.83 L170.49 -36.09 L170.66 -36.47 L170.68 -36.52 L170.69 -36.53 L170.79 -36.71 L171.41 -37.75 L171.53 -37.94 L171.67 -38.10 L172.45 -38.97 L172.61 -39.12 L172.78 -39.26 L173.75 -39.98 L174.10 -40.19 L175.32 -40.78 L175.64 -40.91 L177.13 -41.36 L177.42 -41.42 L179.19 -41.71 L179.43 -41.73 L181.47 -41.83 L181.70 -41.83 L184.08 -41.69 L184.39 -41.65 L186.35 -41.25 L186.73 -41.13 L188.26 -40.52 L188.48 -40.42 L188.69 -40.29 L189.86 -39.49 L190.07 -39.32 L190.26 -39.13 L191.14 -38.13 L191.31 -37.92 L191.45 -37.68 L192.10 -36.42 L192.20 -36.20 L192.27 -35.97 L192.69 -34.37 L192.75 -33.98 L192.90 -32.12 L192.90 -31.84 L192.87 -31.56 L192.80 -31.29 L192.70 -31.03 L192.57 -30.79 L192.41 -30.56 L192.22 -30.36 L192.00 -30.18 L191.77 -30.03 L191.52 -29.91 L191.25 -29.82 L190.98 -29.77 L190.70 -29.75 L177.13 -29.75 L177.04 -29.75 L174.92 -29.69 L174.72 -29.68 L172.80 -29.51 L172.58 -29.48 L170.82 -29.21 L170.57 -29.16 L168.97 -28.78 L168.70 -28.71 L167.26 -28.24 L166.97 -28.13 L165.67 -27.57 L165.37 -27.42 L164.22 -26.77 L163.92 -26.58 L162.90 -25.86 L162.61 -25.63 L161.72 -24.83 L161.45 -24.55 L160.70 -23.70 L160.45 -23.38 L159.82 -22.46 L159.61 -22.11 L159.09 -21.11 L158.93 -20.75 L158.52 -19.66 L158.41 -19.30 L158.10 -18.09 L158.04 -17.75 L157.85 -16.42 L157.82 -16.10 L157.76 -14.65 L157.76 -14.35 L157.82 -12.97 L157.85 -12.65 L158.03 -11.38 L158.10 -11.04 L158.40 -9.87 L158.51 -9.52 L158.92 -8.43 L159.08 -8.08 L159.60 -7.06 L159.79 -6.74 L160.44 -5.78 L160.66 -5.48 L161.43 -4.57 L161.67 -4.32 L162.58 -3.45 L162.85 -3.23 L163.87 -2.44 L164.15 -2.25 L165.27 -1.56 L165.57 -1.40 L166.79 -0.81 L167.09 -0.69 L168.43 -0.20 L168.72 -0.11 L170.19 0.28 L170.46 0.34 L172.06 0.63 L172.31 0.66 L174.05 0.84 L174.27 0.85 L176.16 0.91 L176.34 0.91 L177.70 0.88 L177.87 0.87 L179.17 0.78 L179.35 0.76 L180.59 0.60 L180.77 0.57 L181.94 0.35 L182.14 0.31 L183.24 0.03 L183.45 -0.03 L184.49 -0.36 L184.70 -0.44 L185.68 -0.83 L185.89 -0.92 L186.82 -1.37 L187.01 -1.47 L187.90 -1.98 L188.08 -2.09 L188.92 -2.64 L189.10 -2.76 L189.88 -3.36 L190.06 -3.50 L190.79 -4.14 L190.95 -4.29 L191.64 -4.97 L191.80 -5.13 L192.44 -5.86 L192.58 -6.04 L193.18 -6.82 L193.30 -7.00 L193.49 -7.23 L193.71 -7.43 L193.96 -7.60 L194.22 -7.74 L194.50 -7.84 L194.80 -7.90 L195.09 -7.92 L195.22 -7.92 L195.50 -7.90 L195.79 -7.84 L196.06 -7.75 L196.32 -7.62 L196.56 -7.46 L196.77 -7.27 L196.96 -7.06 L197.12 -6.82 L197.25 -6.56 L197.34 -6.29 L197.40 -6.00 L197.42 -5.72 L197.42 -2.27 L197.44 -1.91 L197.50 -1.63 L197.59 -1.36 L197.72 -1.10 L197.88 -0.86 L198.06 -0.65 L198.28 -0.46 L198.52 -0.30 L198.78 -0.17 L199.05 -0.08 L199.33 -0.02 L199.69 0.00 L206.89 0.00 L207.25 -0.02 L207.53 -0.08 L207.81 -0.17 L208.06 -0.30 L208.30 -0.46 L208.52 -0.65 L208.71 -0.86 L208.87 -1.10 L208.99 -1.36 L209.09 -1.63 L209.14 -1.91 L209.17 -2.27 L209.17 -9.14 L209.14 -9.50 L209.09 -9.78 L208.99 -10.06 L208.87 -10.31 L208.71 -10.55 L208.52 -10.77 L208.30 -10.96 L208.06 -11.12 L207.81 -11.24 L207.53 -11.34 L207.25 -11.39 L206.89 -11.42 L205.95 -11.42 L205.66 -11.44 L205.38 -11.49 L205.11 -11.58 L204.85 -11.71 L204.61 -11.87 L204.39 -12.06 L204.20 -12.28 L204.04 -12.52 L203.92 -12.77 L203.82 -13.05 L203.77 -13.33 L203.75 -13.62 L203.75 -31.60 L203.75 -31.73 L203.67 -33.81 L203.64 -34.09 L203.41 -35.94 L203.36 -36.25 L202.99 -37.94 L202.90 -38.26 L202.39 -39.79 L202.26 -40.14 L201.62 -41.52 L201.43 -41.86 L200.67 -43.11 L200.44 -43.44 L199.54 -44.58 L199.27 -44.87 L198.22 -45.91 L197.93 -46.16 L196.74 -47.09 L196.43 -47.30 L195.08 -48.12 L194.77 -48.29 L193.27 -48.99 L192.96 -49.12 L191.29 -49.71 L191.00 -49.80 L189.14 -50.27 L188.88 -50.33 L186.84 -50.67 L186.60 -50.70 L184.38 -50.91 L184.17 -50.93 L181.76 -51.00 L181.57 -51.00 L179.43 -50.94 L179.23 -50.93 L177.21 -50.75 L176.99 -50.72 L175.11 -50.43 L174.87 -50.39 L173.11 -49.99 L172.87 -49.92 L171.23 -49.41 L170.98 -49.32 L169.46 -48.71 L169.20 -48.59 L167.81 -47.88 L167.54 -47.73 L166.26 -46.92 L166.00 -46.74 L164.84 -45.84 L164.59 -45.62 L163.55 -44.64 L163.32 -44.40 L162.41 -43.33 L162.20 -43.06 L161.40 -41.91 L161.22 -41.62 L160.53 -40.37 L160.39 -40.07 L159.80 -38.71 L159.69 -38.42 L159.51 -37.86 L159.43 -37.50 L159.39 -37.21ZM168.99 -17.73 L169.09 -17.98 L169.22 -18.22 L169.64 -18.92 L169.80 -19.15 L170.00 -19.36 L170.60 -19.94 L170.80 -20.11 L171.02 -20.26 L171.89 -20.76 L172.09 -20.86 L172.29 -20.94 L173.49 -21.35 L173.83 -21.44 L175.39 -21.70 L175.65 -21.73 L177.61 -21.83 L177.72 -21.83 L190.69 -21.83 L190.99 -21.81 L191.28 -21.75 L191.55 -21.66 L191.82 -21.53 L192.06 -21.36 L192.28 -21.16 L192.47 -20.94 L192.62 -20.69 L192.75 -20.42 L192.83 -20.14 L192.88 -19.85 L192.89 -19.55 L192.89 -19.49 L192.88 -19.32 L192.80 -18.66 L192.78 -18.50 L192.66 -17.86 L192.62 -17.69 L192.45 -17.07 L192.40 -16.91 L192.18 -16.30 L192.12 -16.14 L191.85 -15.55 L191.77 -15.40 L191.46 -14.82 L191.37 -14.68 L191.00 -14.11 L190.91 -13.98 L190.49 -13.42 L190.40 -13.31 L189.94 -12.77 L189.84 -12.66 L189.34 -12.16 L189.23 -12.06 L188.69 -11.58 L188.58 -11.49 L187.99 -11.03 L187.88 -10.95 L187.25 -10.52 L187.14 -10.45 L186.47 -10.05 L186.36 -9.99 L185.64 -9.61 L185.53 -9.56 L184.78 -9.22 L184.65 -9.17 L183.88 -8.88 L183.76 -8.83 L182.97 -8.59 L182.84 -8.55 L182.02 -8.35 L181.90 -8.32 L181.05 -8.16 L180.93 -8.14 L180.05 -8.03 L179.93 -8.02 L179.02 -7.95 L178.91 -7.94 L177.97 -7.92 L177.86 -7.92 L176.91 -7.94 L176.78 -7.95 L175.90 -8.03 L175.76 -8.04 L174.95 -8.17 L174.80 -8.20 L174.07 -8.37 L173.89 -8.41 L173.24 -8.62 L173.05 -8.69 L172.47 -8.93 L172.28 -9.02 L171.75 -9.30 L171.56 -9.41 L171.10 -9.73 L170.91 -9.87 L170.51 -10.20 L170.33 -10.38 L170.00 -10.72 L169.83 -10.93 L169.56 -11.29 L169.41 -11.52 L169.19 -11.91 L169.07 -12.16 L168.90 -12.58 L168.82 -12.83 L168.69 -13.30 L168.64 -13.55 L168.56 -14.08 L168.53 -14.30 L168.51 -14.85 L168.51 -15.15 L168.62 -16.37 L168.66 -16.60 L168.71 -16.82ZM291.90 -36.91 L291.95 -36.62 L292.03 -36.34 L292.16 -36.07 L292.31 -35.82 L292.50 -35.60 L292.72 -35.40 L292.96 -35.23 L293.23 -35.10 L293.50 -35.00 L293.79 -34.94 L294.16 -34.92 L300.98 -34.92 L301.35 -34.94 L301.64 -35.00 L301.92 -35.10 L302.18 -35.23 L302.42 -35.40 L302.64 -35.61 L302.83 -35.83 L302.99 -36.09 L303.16 -36.47 L303.18 -36.52 L303.19 -36.53 L303.29 -36.71 L303.91 -37.75 L304.03 -37.94 L304.17 -38.10 L304.95 -38.97 L305.11 -39.12 L305.28 -39.26 L306.25 -39.98 L306.60 -40.19 L307.82 -40.78 L308.14 -40.91 L309.63 -41.36 L309.92 -41.42 L311.69 -41.71 L311.93 -41.73 L313.97 -41.83 L314.20 -41.83 L316.58 -41.69 L316.89 -41.65 L318.85 -41.25 L319.23 -41.13 L320.76 -40.52 L320.98 -40.42 L321.19 -40.29 L322.36 -39.49 L322.57 -39.32 L322.76 -39.13 L323.64 -38.13 L323.81 -37.92 L323.95 -37.68 L324.60 -36.42 L324.70 -36.20 L324.77 -35.97 L325.19 -34.37 L325.25 -33.98 L325.40 -32.12 L325.40 -31.84 L325.37 -31.56 L325.30 -31.29 L325.20 -31.03 L325.07 -30.79 L324.91 -30.56 L324.72 -30.36 L324.50 -30.18 L324.27 -30.03 L324.02 -29.91 L323.75 -29.82 L323.48 -29.77 L323.20 -29.75 L309.63 -29.75 L309.54 -29.75 L307.42 -29.69 L307.22 -29.68 L305.30 -29.51 L305.08 -29.48 L303.32 -29.21 L303.07 -29.16 L301.47 -28.78 L301.20 -28.71 L299.76 -28.24 L299.47 -28.13 L298.17 -27.57 L297.87 -27.42 L296.72 -26.77 L296.42 -26.58 L295.40 -25.86 L295.11 -25.63 L294.22 -24.83 L293.95 -24.55 L293.20 -23.70 L292.95 -23.38 L292.32 -22.46 L292.11 -22.11 L291.59 -21.11 L291.43 -20.75 L291.02 -19.66 L290.91 -19.30 L290.60 -18.09 L290.54 -17.75 L290.35 -16.42 L290.32 -16.10 L290.26 -14.65 L290.26 -14.35 L290.32 -12.97 L290.35 -12.65 L290.53 -11.38 L290.60 -11.04 L290.90 -9.87 L291.01 -9.52 L291.42 -8.43 L291.58 -8.08 L292.10 -7.06 L292.29 -6.74 L292.94 -5.78 L293.16 -5.48 L293.93 -4.57 L294.17 -4.32 L295.08 -3.45 L295.35 -3.23 L296.37 -2.44 L296.65 -2.25 L297.77 -1.56 L298.07 -1.40 L299.29 -0.81 L299.59 -0.69 L300.93 -0.20 L301.22 -0.11 L302.69 0.28 L302.96 0.34 L304.56 0.63 L304.81 0.66 L306.55 0.84 L306.77 0.85 L308.66 0.91 L308.84 0.91 L310.20 0.88 L310.37 0.87 L311.67 0.78 L311.85 0.76 L313.09 0.60 L313.27 0.57 L314.44 0.35 L314.64 0.31 L315.74 0.03 L315.95 -0.03 L316.99 -0.36 L317.20 -0.44 L318.18 -0.83 L318.39 -0.92 L319.32 -1.37 L319.51 -1.47 L320.40 -1.98 L320.58 -2.09 L321.42 -2.64 L321.60 -2.76 L322.38 -3.36 L322.56 -3.50 L323.29 -4.14 L323.45 -4.29 L324.14 -4.97 L324.30 -5.13 L324.94 -5.86 L325.08 -6.04 L325.68 -6.82 L325.80 -7.00 L325.99 -7.23 L326.21 -7.43 L326.46 -7.60 L326.72 -7.74 L327.00 -7.84 L327.30 -7.90 L327.59 -7.92 L327.72 -7.92 L328.00 -7.90 L328.29 -7.84 L328.56 -7.75 L328.82 -7.62 L329.06 -7.46 L329.27 -7.27 L329.46 -7.06 L329.62 -6.82 L329.75 -6.56 L329.84 -6.29 L329.90 -6.00 L329.92 -5.72 L329.92 -2.27 L329.94 -1.91 L330.00 -1.63 L330.09 -1.36 L330.22 -1.10 L330.38 -0.86 L330.56 -0.65 L330.78 -0.46 L331.02 -0.30 L331.28 -0.17 L331.55 -0.08 L331.83 -0.02 L332.19 0.00 L339.39 0.00 L339.75 -0.02 L340.03 -0.08 L340.31 -0.17 L340.56 -0.30 L340.80 -0.46 L341.02 -0.65 L341.21 -0.86 L341.37 -1.10 L341.49 -1.36 L341.59 -1.63 L341.64 -1.91 L341.67 -2.27 L341.67 -9.14 L341.64 -9.50 L341.59 -9.78 L341.49 -10.06 L341.37 -10.31 L341.21 -10.55 L341.02 -10.77 L340.80 -10.96 L340.56 -11.12 L340.31 -11.24 L340.03 -11.34 L339.75 -11.39 L339.39 -11.42 L338.45 -11.42 L338.16 -11.44 L337.88 -11.49 L337.61 -11.58 L337.35 -11.71 L337.11 -11.87 L336.89 -12.06 L336.70 -12.28 L336.54 -12.52 L336.42 -12.77 L336.32 -13.05 L336.27 -13.33 L336.25 -13.62 L336.25 -31.60 L336.25 -31.73 L336.17 -33.81 L336.14 -34.09 L335.91 -35.94 L335.86 -36.25 L335.49 -37.94 L335.40 -38.26 L334.89 -39.79 L334.76 -40.14 L334.12 -41.52 L333.93 -41.86 L333.17 -43.11 L332.94 -43.44 L332.04 -44.58 L331.77 -44.87 L330.72 -45.91 L330.43 -46.16 L329.24 -47.09 L328.93 -47.30 L327.58 -48.12 L327.27 -48.29 L325.77 -48.99 L325.46 -49.12 L323.79 -49.71 L323.50 -49.80 L321.64 -50.27 L321.38 -50.33 L319.34 -50.67 L319.10 -50.70 L316.88 -50.91 L316.67 -50.93 L314.26 -51.00 L314.07 -51.00 L311.93 -50.94 L311.73 -50.93 L309.71 -50.75 L309.49 -50.72 L307.61 -50.43 L307.37 -50.39 L305.61 -49.99 L305.37 -49.92 L303.73 -49.41 L303.48 -49.32 L301.96 -48.71 L301.70 -48.59 L300.31 -47.88 L300.04 -47.73 L298.76 -46.92 L298.50 -46.74 L297.34 -45.84 L297.09 -45.62 L296.05 -44.64 L295.82 -44.40 L294.91 -43.33 L294.70 -43.06 L293.90 -41.91 L293.72 -41.62 L293.03 -40.37 L292.89 -40.07 L292.30 -38.71 L292.19 -38.42 L292.01 -37.86 L291.93 -37.50 L291.89 -37.21ZM301.49 -17.73 L301.59 -17.98 L301.72 -18.22 L302.14 -18.92 L302.30 -19.15 L302.50 -19.36 L303.10 -19.94 L303.30 -20.11 L303.52 -20.26 L304.39 -20.76 L304.59 -20.86 L304.79 -20.94 L305.99 -21.35 L306.33 -21.44 L307.89 -21.70 L308.15 -21.73 L310.11 -21.83 L310.22 -21.83 L323.19 -21.83 L323.49 -21.81 L323.78 -21.75 L324.05 -21.66 L324.32 -21.53 L324.56 -21.36 L324.78 -21.16 L324.97 -20.94 L325.12 -20.69 L325.25 -20.42 L325.33 -20.14 L325.38 -19.85 L325.39 -19.55 L325.39 -19.49 L325.38 -19.32 L325.30 -18.66 L325.28 -18.50 L325.16 -17.86 L325.12 -17.69 L324.95 -17.07 L324.90 -16.91 L324.68 -16.30 L324.62 -16.14 L324.35 -15.55 L324.27 -15.40 L323.96 -14.82 L323.87 -14.68 L323.50 -14.11 L323.41 -13.98 L322.99 -13.42 L322.90 -13.31 L322.44 -12.77 L322.34 -12.66 L321.84 -12.16 L321.73 -12.06 L321.19 -11.58 L321.08 -11.49 L320.49 -11.03 L320.38 -10.95 L319.75 -10.52 L319.64 -10.45 L318.97 -10.05 L318.86 -9.99 L318.14 -9.61 L318.03 -9.56 L317.28 -9.22 L317.15 -9.17 L316.38 -8.88 L316.26 -8.83 L315.47 -8.59 L315.34 -8.55 L314.52 -8.35 L314.40 -8.32 L313.55 -8.16 L313.43 -8.14 L312.55 -8.03 L312.43 -8.02 L311.52 -7.95 L311.41 -7.94 L310.47 -7.92 L310.36 -7.92 L309.41 -7.94 L309.28 -7.95 L308.40 -8.03 L308.26 -8.04 L307.45 -8.17 L307.30 -8.20 L306.57 -8.37 L306.39 -8.41 L305.74 -8.62 L305.55 -8.69 L304.97 -8.93 L304.78 -9.02 L304.25 -9.30 L304.06 -9.41 L303.60 -9.73 L303.41 -9.87 L303.01 -10.20 L302.83 -10.38 L302.50 -10.72 L302.33 -10.93 L302.06 -11.29 L301.91 -11.52 L301.69 -11.91 L301.57 -12.16 L301.40 -12.58 L301.32 -12.83 L301.19 -13.30 L301.14 -13.55 L301.06 -14.08 L301.03 -14.30 L301.01 -14.85 L301.01 -15.15 L301.12 -16.37 L301.16 -16.60 L301.21 -16.82ZM75.34 -1.36 L75.47 -1.10 L75.63 -0.86 L75.81 -0.65 L76.03 -0.46 L76.27 -0.30 L76.53 -0.17 L76.80 -0.08 L77.08 -0.02 L77.44 0.00 L84.23 0.00 L84.59 -0.02 L84.87 -0.08 L85.14 -0.17 L85.40 -0.30 L85.64 -0.46 L85.85 -0.65 L86.04 -0.86 L86.20 -1.10 L86.33 -1.36 L86.42 -1.63 L86.48 -1.91 L86.50 -2.27 L86.50 -47.73 L86.48 -48.09 L86.42 -48.37 L86.33 -48.64 L86.20 -48.90 L86.04 -49.14 L85.85 -49.35 L85.64 -49.54 L85.40 -49.70 L85.14 -49.83 L84.87 -49.92 L84.59 -49.98 L84.23 -50.00 L77.44 -50.00 L77.08 -49.98 L76.80 -49.92 L76.53 -49.83 L76.27 -49.70 L76.03 -49.54 L75.81 -49.35 L75.63 -49.14 L75.47 -48.90 L75.34 -48.64 L75.25 -48.37 L75.19 -48.09 L75.17 -47.73 L75.17 -2.27 L75.19 -1.91 L75.25 -1.63Z';
  // The logo takes the colour of its box (`color` on .cw-circle and on
  // .cw-header-left), which comes from the widget theme.
  var LOGO_COLOR = 'currentColor';
  function mkEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    for (var k in attrs) el.setAttribute(k, String(attrs[k]));
    return el;
  }
  function mkSvg(w, h, vb) { return mkEl('svg', { width: w, height: h, viewBox: vb, fill: 'none' }); }

  function makeLogoSvg() {
    var svg = mkSvg(14, 14, LOGO_VIEWBOX);
    svg.appendChild(mkEl('path', { d: LOGO_MARK, fill: LOGO_COLOR, 'fill-rule': 'evenodd' }));
    return svg;
  }

  // The wordmark replaces the text wordmark of the header. Its accessible name
  // stays the text it replaces.
  function makeWordmarkSvg() {
    var svg = mkSvg(49.6, 10.37, WORDMARK_VIEWBOX);
    svg.setAttribute('class', 'cw-wordmark');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Cinatra');
    svg.appendChild(mkEl('path', { d: WORDMARK, fill: LOGO_COLOR, 'fill-rule': 'evenodd' }));
    return svg;
  }

  // ---------------------------------------------------------------------------
  // DOM: collapsed circle
  // ---------------------------------------------------------------------------
  var circle = document.createElement('button');
  circle.className = 'cw-circle';
  circle.type = 'button';
  circle.appendChild(makeLogoSvg());
  shadow.appendChild(circle);

  // ---------------------------------------------------------------------------
  // Circle drag-to-reposition (session-only, no persistence)
  // ---------------------------------------------------------------------------
  function applyCirclePos(left, top) {
    circle.style.left = left + 'px';
    circle.style.top = top + 'px';
    circle.style.right = 'auto';
    circle.style.bottom = 'auto';
  }
  function clampCirclePos(left, top) {
    left = Math.max(0, Math.min(window.innerWidth - 32, left));
    top = Math.max(0, Math.min(window.innerHeight - 32, top));
    return { left: left, top: top };
  }

  var circleDragging = false;
  var circleDragStartX = 0, circleDragStartY = 0;
  var circleDragStartLeft = 0, circleDragStartTop = 0;
  var circleDragMoved = false;
  var CIRCLE_DRAG_THRESHOLD = 4;

  circle.addEventListener('mousedown', function(e) {
    e.preventDefault();
    var rect = circle.getBoundingClientRect();
    circleDragStartX = e.clientX;
    circleDragStartY = e.clientY;
    circleDragStartLeft = rect.left;
    circleDragStartTop = rect.top;
    circleDragging = true;
    circleDragMoved = false;
  });

  // ---------------------------------------------------------------------------
  // DOM: expanded widget — panel (header + body)
  // ---------------------------------------------------------------------------
  var currentWidth = 580;
  var currentPanelHeight = 460;   // total panel height (header + body)
  var MIN_PANEL_HEIGHT = 460;
  var userResizedPanel = false;   // a manual drag pins the height (disables auto-grow)

  function maxPanelHeight() { return Math.max(MIN_PANEL_HEIGHT, window.innerHeight - 120); }

  function setWidgetSize() {
    cwWidget.style.width = currentWidth + 'px';
    cwWidget.style.height = currentPanelHeight + 'px';
  }

  var cwWidget = document.createElement('div');
  cwWidget.className = 'cw-widget';
  cwWidget.style.display = 'none';
  shadow.appendChild(cwWidget);

  var resizeEl = document.createElement('div');
  resizeEl.className = 'cw-resize';
  cwWidget.appendChild(resizeEl);

  var panel = document.createElement('div');
  panel.className = 'cw-panel';
  cwWidget.appendChild(panel);

  var panelHeader = document.createElement('div');
  panelHeader.className = 'cw-panel-header';
  panel.appendChild(panelHeader);

  var headerLeft = document.createElement('div');
  headerLeft.className = 'cw-header-left';
  headerLeft.appendChild(makeLogoSvg());
  headerLeft.appendChild(makeWordmarkSvg());
  panelHeader.appendChild(headerLeft);

  var closeBtn = document.createElement('button');
  closeBtn.className = 'cw-close';
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.textContent = '×';
  panelHeader.appendChild(closeBtn);

  // Visually-hidden aria-live region: mirrors iframe a11y uplinks (textContent).
  var a11yLive = document.createElement('div');
  a11yLive.className = 'cw-a11y-live';
  a11yLive.setAttribute('role', 'status');
  a11yLive.setAttribute('aria-live', 'polite');
  panel.appendChild(a11yLive);

  // Conversation body host — the sandboxed embed iframe is mounted here on the
  // first open. It is the panel's ONLY body: whatever the person needs to see
  // before they are signed in (including the sign-in itself) is drawn by the
  // frame, on the Cinatra origin.
  var frameHost = document.createElement('div');
  frameHost.className = 'cw-frame-host';
  panel.appendChild(frameHost);

  // ---------------------------------------------------------------------------
  // State
  //
  // Note what is NOT here since protocol 2 (cinatra#2674): no `userToken`, no
  // PKCE handshake, no popup watcher, no panel mode. This shell holds no
  // credential and no authentication state, so there is none to lose, expire or
  // leak — the frame owns all of it.
  // ---------------------------------------------------------------------------
  var isOpen = false;

  // ---------------------------------------------------------------------------
  // CMS SEAM 3 of 4 — the CANONICAL RESOURCE ACCESSOR.
  //
  // These are the PUBLIC selectors for the `cms` block of the CONTEXT message,
  // and the parent's OWN canonical resource for apply_intent. Nothing here is
  // authority and nothing here is secret: the instance re-derives the
  // authoritative site, org, origin, agent and canonical instance from its own
  // rows and denies on any mismatch.
  //
  // The two hosts answer "what is on screen" in genuinely different ways, and
  // that is the whole seam. WordPress edits in a CLIENT editor store, so the
  // selectors are read live from `wp.data` (with the classic-editor DOM as the
  // fallback). Drupal node edit forms are SERVER-rendered, so the module hands the
  // selectors down through its settings broker. Both are mapped here onto the ONE
  // shared shape the rest of the file uses, and every value is normalized to a
  // string exactly once, right here.
  // ---------------------------------------------------------------------------
  function buildContentContext() {
    if (CMS === 'wordpress') {
      var postId =
        (window.wp && window.wp.data &&
          window.wp.data.select('core/editor') &&
          window.wp.data.select('core/editor').getCurrentPostId &&
          window.wp.data.select('core/editor').getCurrentPostId()) ||
        (document.querySelector('#post_ID') && document.querySelector('#post_ID').value) ||
        '';

      var postStatus =
        (window.wp && window.wp.data &&
          window.wp.data.select('core/editor') &&
          window.wp.data.select('core/editor').getEditedPostAttribute &&
          window.wp.data.select('core/editor').getEditedPostAttribute('status')) ||
        (document.querySelector('#post-status-display') &&
          document.querySelector('#post-status-display').textContent.trim().toLowerCase()) ||
        '';

      return {
        instanceId:   asSelector(config.instanceId),
        siteId:       asSelector(config.siteId),
        resourceId:   asSelector(postId),
        resourceType: asSelector(typeof window.typenow !== 'undefined' ? window.typenow : ''),
        status:       asSelector(postStatus),
      };
    }
    return {
      instanceId:   asSelector(config.instanceId),
      siteId:       asSelector(config.siteId),
      resourceId:   asSelector(config.nodeId),
      resourceType: asSelector(config.nodeBundle),
      status:       asSelector(config.nodeStatus),
    };
  }

  // ---------------------------------------------------------------------------
  // CSPRNG id minting. base64url(no padding) of a random byte array — the ONLY
  // cryptographic thing left in this file now that the sign-in ceremony belongs to
  // the frame. It mints the bridge correlationId; it mints no PKCE verifier,
  // because this shell starts no PKCE transaction.
  // ---------------------------------------------------------------------------
  function b64url(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) { s += String.fromCharCode(bytes[i]); }
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function randB64url(n) {
    var a = new Uint8Array(n);
    crypto.getRandomValues(a);
    return b64url(a);
  }

  // ---------------------------------------------------------------------------
  // §12/§12b PARENT-SIDE BRIDGE — the host half of the parent↔iframe embed
  // protocol.
  //
  // The iframe (`/embed/assistant`) is the SOLE session owner AND the sole holder
  // of the person's credential. This shell delivers ONE selector-only CONTEXT
  // message per frame document and services the closed set of iframe→parent
  // uplinks. Every trust-boundary control is enforced here: origin + source-window
  // binding, schema/protocolVersion/nonce agreement, dual monotonic seq behind a
  // closed type set, one context per document with an epoch reset on replacement,
  // the credential-shaped value refusal on every send and both inbound transports,
  // apply_intent untrusted-selector permission checks + bounded LRU dedup, and the
  // resize clamp.
  //
  // TRANSPORT (§12b): the iframe transfers one MessageChannel endpoint in READY;
  // the parent RETAINS it and sends the CONTEXT message over that port. Steady-
  // state uplinks then ride the same entangled port. The WINDOW transport remains
  // for a frame that transfers no port (unless the deployment sets `requirePort`)
  // and is origin-pinned when used. At protocol 2 the port is DEFENCE IN DEPTH,
  // not the credential wall — the credential wall is that no credential exists
  // here at all.
  // ---------------------------------------------------------------------------
  var iframeEl = null;          // the mounted embed iframe (null until first open)
  var frameWindow = null;       // iframeEl.contentWindow captured at load
  var frameNonce = null;        // the READY nonce the frame minted (echoed in context)
  var correlationId = null;     // parent-minted CSPRNG id, echoed by every uplink
  var contextSent = false;      // one CONTEXT per frame DOCUMENT (a reload starts an epoch)
  var inboundSeqLast = null;    // iframe->parent monotonic gate (READY seeds it)
  var outboundSeqLast = null;   // parent->iframe monotonic counter (context = 0)
  var appliedLru = [];          // §6f bounded seen apply-id LRU for this correlationId
  var activePort = null;        // §12b the MessagePort the iframe transferred in READY (null in window mode)
  var activeTransport = null;   // 'port' | 'window' — chosen at READY
  var frameRefused = false;     // one-shot: the frame cannot be framed (see mountBridgeIframe)
  var bridgeEpochs = 0;         // retired epochs on this frame (bounded — see MAX_BRIDGE_EPOCHS)
  var MAX_BRIDGE_EPOCHS = 64;   // a real reload needs a handful; this is the ceiling on manufactured ones

  // §12b CHANNEL BINDING: when true, a READY that transfers NO port is REFUSED, so
  // the window transport cannot be selected merely by stripping the transferred
  // port. Defaults FALSE (a frame that transfers no port still works). At protocol
  // 2 this is a channel-binding knob, not a credential control — the message
  // carries no credential either way, and the worst a misdelivered CONTEXT can do
  // is tell a replacement document which resource is on screen. A deployment
  // hardens by setting `requirePort` in its CMS settings broker.
  var requirePort = (config.requirePort === true);

  // A CSPRNG base64url correlationId carrying >=128 bits (24 base64url chars ==
  // 144 bits), satisfying ID_PATTERN (§6b).
  function mintCorrelationId() {
    return randB64url(18);
  }

  // ---------------------------------------------------------------------------
  // THREAD CONTINUITY (cinatra#2683, epic #2564 S8f).
  //
  // The CONTEXT message used to say `threadId: correlationId` — "one thread per
  // framed session". That made the widget's conversation END at every page load:
  // a reload mints a new correlationId, so the frame asked to resume a thread that
  // had never existed, the instance answered 404, and the person's history was
  // gone. The instance's restore path was correct the whole time; the widget could
  // never exercise it, because it never asked twice for the same thread.
  //
  // TWO IDS THAT WERE ONE, AND SHOULD NOT HAVE BEEN. The correlationId is a
  // SECURITY binding — a per-document CSPRNG nonce that every uplink must echo —
  // and it stays exactly that, minted fresh for every document and every epoch.
  // The thread id is PUBLIC CONTEXT: a selector naming which conversation to
  // resume, which the instance authorizes against the frame's own signed-in reader
  // before it serves a single message. Only the second one is remembered here.
  //
  // KEYED BY (SITE, USER), AND IT REFUSES TO GUESS THE USER. `localStorage` is
  // already scoped to the CMS site's origin; the key adds the instance and the
  // assistant, and the CMS USER — because one browser profile can be two people on
  // a shared workstation, and resuming the first person's thread as the second is
  // a broken widget (the instance refuses every turn on a thread the reader does
  // not own). When the host cannot say who is looking, NOTHING is stored and the
  // per-bootstrap behaviour above is what happens — the safe direction, and a
  // silent one only because it is the behaviour that shipped.
  //
  // NOTHING NEW GOES ON THE WIRE. The CONTEXT message carries the same one
  // `session.threadId` field it always did; this only changes WHICH id that is.
  // The stored value is a thread id and nothing else — never a credential, which
  // this shell does not have — and it is bound-checked against the same
  // ID_PATTERN the frame's schema applies, so a corrupt or hand-edited entry mints
  // a fresh thread instead of taking the session down.
  // ---------------------------------------------------------------------------
  var THREAD_STORE_PREFIX = 'cinatra.widget.thread.v1';
  // A remembered conversation lives a WEEK FROM WHEN IT STARTED, and the clock is
  // NOT restarted by use. Refreshing on every read would let one entry live
  // forever, and this bound is doing real work: the instance refuses a thread the
  // reader does not own, so an entry that becomes unusable — the same person at
  // this CMS signing into Cinatra as somebody else — is refused until it expires.
  // Ending that within a week is the difference between a bad day and a widget
  // that is permanently broken on that machine.
  //
  // THE HONEST LIMIT. Recovering FASTER than the expiry needs the frame to tell
  // the parent "that thread is not mine", and there is no such uplink in protocol
  // 2. Adding one is a protocol change, so it is not smuggled in here; it is
  // written down as the remedy if that case is ever seen.
  var THREAD_STORE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

  /**
   * WHO is looking, as the CMS already tells this page — `userSettings.uid` in
   * wp-admin, `drupalSettings.user.uid` in Drupal. Best effort by design: this is
   * a STORAGE KEY component, never an authority and never sent anywhere, and a
   * host that publishes neither gets no persistence at all rather than a shared
   * bucket. Returns '' when there is no answer.
   */
  function cmsUserKey() {
    var uid;
    try {
      if (CMS === 'wordpress') {
        var us = window.userSettings;
        uid = us && us.uid;
      } else {
        var ds = window.drupalSettings;
        uid = ds && ds.user && ds.user.uid;
      }
    } catch (_) {
      return '';
    }
    if (uid === undefined || uid === null) return '';
    var key = String(uid).trim();
    // ZERO IS NOT A PERSON. Both CMSes spell "anonymous" as user 0, and treating
    // it as an identity would make one shared bucket for every signed-out visitor
    // at that browser — the exact thing keying by user exists to prevent.
    if (!key || key === '0') return '';
    return key;
  }

  /** The (site, user) key, or null when there is no user to key on. */
  function threadStoreKey() {
    var user = cmsUserKey();
    if (!user) return null;
    var instanceId = asSelector(config.instanceId);
    if (!instanceId) return null;
    return THREAD_STORE_PREFIX + '|' + cinatraOrigin + '|' + instanceId +
      '|' + EMBED_ASSISTANT + '|' + user;
  }

  /** `localStorage`, or null. Access ITSELF can throw (disabled storage, a
   *  private window), so this is the only place that touches it. */
  function threadStore() {
    try {
      var s = window.localStorage;
      return (s && typeof s.getItem === 'function' && typeof s.setItem === 'function') ? s : null;
    } catch (_) {
      return null;
    }
  }

  function readStoredThreadId(key) {
    var store = threadStore();
    if (!store) return null;
    var raw;
    try { raw = store.getItem(key); } catch (_) { return null; }
    if (typeof raw !== 'string' || !raw) return null;
    var entry;
    try { entry = JSON.parse(raw); } catch (_) { return null; }
    if (!entry || typeof entry !== 'object') return null;
    if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) return null;
    if (typeof entry.at !== 'number' || !isFinite(entry.at)) return null;
    var age = Date.now() - entry.at;
    // A FUTURE-DATED entry (a hand-edit, or a clock that moved) is refused rather
    // than trusted — otherwise it would outlive every bound this function has.
    if (age < 0 || age > THREAD_STORE_MAX_AGE_MS) return null;
    return { id: entry.id, at: entry.at };
  }

  function writeStoredThreadId(key, id) {
    // THE SAME CHOKE POINT THE BRIDGE USES, ON THE WAY INTO STORAGE. Storage is
    // the one place a credential could come to REST rather than merely pass
    // through, which is why the gate forbade it outright before this slice. The
    // ban is now a channel: exactly one value may be written, it must be a
    // thread id by shape, and it is run through the SAME credential guard every
    // outbound message is. A value that is neither is not written at all.
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) return;
    if (containsCredentialShapedValue(id)) return;
    var store = threadStore();
    if (!store) return;
    // A full or refusing quota must never take the widget down: the conversation
    // still works, it just stops being remembered.
    // `at` is WHEN THE CONVERSATION STARTED. There is exactly one write — the
    // mint — so use never restarts the clock; see THREAD_STORE_MAX_AGE_MS for why
    // that matters more than "the thread I use daily never expires".
    try { store.setItem(key, JSON.stringify({ id: id, at: Date.now() })); } catch (_) {}
  }

  /**
   * The thread this document should continue, minting one the first time.
   *
   * Every path returns an ID_PATTERN-valid id, so the CONTEXT message is
   * composable whatever storage does — including the no-storage and no-user
   * paths, which return a freshly minted id exactly as before this change.
   */
  function resolveThreadId() {
    var key = threadStoreKey();
    if (!key) return mintCorrelationId();
    var stored = readStoredThreadId(key);
    if (stored) return stored.id;
    var id = mintCorrelationId();
    writeStoredThreadId(key, id);
    return id;
  }

  // §6c per-direction monotonic gate: a seq must be a nonnegative integer and, on
  // any direction after the first accepted value, strictly increase.
  function acceptInboundSeq(seq) {
    if (typeof seq !== 'number' || !isFinite(seq) || Math.floor(seq) !== seq || seq < 0) return false;
    if (inboundSeqLast !== null && seq <= inboundSeqLast) return false;
    inboundSeqLast = seq;
    return true;
  }
  function nextOutboundSeq() {
    var next = (outboundSeqLast === null ? -1 : outboundSeqLast) + 1;
    outboundSeqLast = next;
    return next;
  }

  // WINDOW transport (§12b): ALWAYS an explicit origin, NEVER "*" (§6a outbound).
  // Posts to the frame window. Used only when the iframe transferred no port and
  // `requirePort` is off. cinatraOrigin is resolved once and is a real origin
  // (never "*"/empty — the mount aborts otherwise), so the "never '*'" invariant
  // holds structurally.
  function postToFrame(message) {
    if (!frameWindow) return false;
    frameWindow.postMessage(message, cinatraOrigin);
    return true;
  }

  // Send a parent->iframe message over the transport chosen at READY.
  //
  // THE OUTBOUND GUARD RUNS HERE, ON EVERY PATH (cinatra#2674). Whatever the
  // caller composed, a payload carrying a credential-shaped value AT ANY DEPTH is
  // REFUSED rather than transmitted: the parity gate proves the guard exists, and
  // this function is the single choke point that proves it always runs. A message
  // that never leaves is strictly better than one the frame rejects on arrival.
  // Returns whether the message was actually sent, so the caller can fail closed
  // instead of assuming delivery.
  function sendToFrame(message) {
    // A composer that REFUSED to build a message returns null (see
    // buildEmbedContext). Posting that null would be an empty envelope on the
    // wire; the refusal must be a non-send.
    if (!message || typeof message !== 'object') { return false; }
    if (containsCredentialShapedValue(message)) {
      // Deliberately says nothing about WHAT matched: a refusal must not become a
      // place where a credential is echoed into a console.
      console.warn('[cinatra] refusing to post a credential-shaped value to the assistant frame');
      return false;
    }
    if (activeTransport === 'port' && activePort) {
      activePort.postMessage(message);
      return true;
    }
    return postToFrame(message);
  }

  // §3a READY validator (pre-context; the ONLY message without a correlationId).
  // The protocolVersion literal is pinned: a protocol-1 frame cannot negotiate.
  function isValidReady(d) {
    return !!d && d.type === MSG.ready &&
      d.protocolVersion === EMBED_PROTOCOL_VERSION &&
      typeof d.nonce === 'string' && ID_PATTERN.test(d.nonce) &&
      // A non-negative integer, proven HERE rather than left to the seq gate:
      // the epoch reset below runs after this check and clears the gate, so this
      // is the last place a malformed seq can be caught before it matters.
      typeof d.seq === 'number' && isFinite(d.seq) &&
      Math.floor(d.seq) === d.seq && d.seq >= 0;
  }

  // The CLOSED uplink type set. Checked BEFORE the seq gate commits, so a message
  // the parent will drop anyway cannot first consume a sequence number. The gate
  // is a scarce, one-way resource: nothing that is not going to be dispatched may
  // spend from it.
  function isKnownUplinkType(type) {
    return type === MSG.resize || type === MSG.focus ||
      type === MSG.a11y || type === MSG.applyIntent;
  }

  // §5 uplink common envelope validator (post-context): the closed type set,
  // protocolVersion, the echoed correlationId, and — last, because accepting it
  // MUTATES the gate — a monotonic seq for the iframe->parent direction.
  function validUplinkEnvelope(d) {
    if (!d || d.protocolVersion !== EMBED_PROTOCOL_VERSION) return false;
    if (!isKnownUplinkType(d.type)) return false;
    if (typeof d.correlationId !== 'string' || d.correlationId !== correlationId) return false;
    if (!acceptInboundSeq(d.seq)) return false;
    return true;
  }

  // §4: build the ONE inbound CONTEXT message — mint the correlationId, echo the
  // frame nonce, seq=0, and carry PUBLIC SELECTORS ONLY. There is no `auth` block
  // and there is nothing to await: this shell holds no credential, so the message
  // is composed and released synchronously in the same task as the READY that
  // triggered it.
  //
  // EVERY FIELD IS A SELECTOR, NOT AN ASSERTION. `site.siteId`, `cms.instanceId`
  // and `session.assistant` name things the INSTANCE already knows about; it
  // re-derives the authoritative site, org, origin, agent and canonical instance
  // from its own rows and denies on any mismatch. `site.siteId` is the connect-site
  // handle issued at Connect — a public id whose paired `cnx_` credential stays on
  // the CMS server and never enters the browser. It is OMITTED when this site has
  // none (a disambiguator that is not needed must not be invented, and an empty
  // string would fail the frame's strict schema and take the session down over a
  // field the frame does not need).
  //
  // The page URL is deliberately NOT sent: the protocol allows an optional
  // `cms.href` display selector, and the frame does not need one to name the
  // resource.
  //
  // THE NONCE IS RECORDED BEFORE THE COMPOSE CAN REFUSE, and that order is
  // deliberate; the alternative is considered and rejected below.
  // Mutating only after a successful compose would leave `frameNonce` holding
  // whatever it held before — null on the first document and null again after an
  // epoch reset — while the latch is already set, so the refused document's own
  // retry (a replay of the very nonce just refused) would no longer look like a
  // replay, would fall through to the epoch branch, and would spend an epoch every
  // time. Recording it first makes a replay free and leaves
  // only a genuinely new nonce costing an epoch. On refusal the state is: latched,
  // nonce recorded, a fresh correlationId minted that NEVER LEFT THE PARENT (so no
  // uplink can satisfy the correlation binding), no outbound seq consumed, and the
  // frame left in its own neutral pre-context state.
  function buildEmbedContext(nonce) {
    frameNonce = nonce;
    correlationId = mintCorrelationId();
    var ctx = buildContentContext();
    // The cms block is built ONLY from the normalized context — never re-read
    // from raw config, which would reintroduce the untyped value the
    // normalization just removed.
    //
    // THE REQUIRED SELECTOR IS RE-BOUNDED HERE, not merely at mount. The mount
    // bound-checked the value it FRAMED; this reads the CMS
    // config again, one task later, and a page script that changed it in between
    // would put an empty or over-long id into a `.strict()` envelope — which the
    // frame rejects WHOLE, stranding the session in "waiting for host" with
    // nothing to say why. That is precisely the failure the bound exists to
    // prevent, so an unbounded required id means NO MESSAGE rather than a message
    // that cannot be accepted.
    var instanceId = boundedSelector(ctx.instanceId, SELECTOR_MAX.instanceId);
    if (!instanceId) { return null; }
    // Resolved AFTER the refusal above, so a message that will not be sent does
    // not start (or touch) a remembered conversation.
    var threadId = resolveThreadId();
    var cms = { instanceId: instanceId };
    var resourceId = boundedSelector(ctx.resourceId, SELECTOR_MAX.resourceId);
    var resourceType = boundedSelector(ctx.resourceType, SELECTOR_MAX.resourceType);
    var status = boundedSelector(ctx.status, SELECTOR_MAX.status);
    if (resourceId) { cms.resourceId = resourceId; }
    if (resourceType) { cms.resourceType = resourceType; }
    if (status) { cms.status = status; }
    var message = {
      type: MSG.context,
      protocolVersion: EMBED_PROTOCOL_VERSION,
      correlationId: correlationId,
      nonceEcho: frameNonce,
      seq: nextOutboundSeq(),              // parent->iframe counter starts at 0
      session: {
        // The conversation this document CONTINUES (cinatra#2683) — remembered
        // per (site, user), not minted per bootstrap. A public selector: the
        // instance authorizes it against the frame's own signed-in reader.
        threadId: threadId,
        assistant: EMBED_ASSISTANT,        // == ?assistant (a selector, not authority)
      },
      cms: cms,
    };
    var siteId = boundedSelector(ctx.siteId, SELECTOR_MAX.siteId);
    if (siteId) { message.site = { siteId: siteId }; }
    return message;
  }

  // §5/§B9 resize: CLAMP the reported content height to the panel cap (clamp,
  // never reject a merely-tall height; NaN/negative/over-max are schema-dropped).
  function handleResize(height) {
    if (typeof height !== 'number' || !isFinite(height) ||
        Math.floor(height) !== height || height < 0 || height > RESIZE_MAX_HEIGHT) {
      return; // schema-reject
    }
    if (userResizedPanel) return; // a manual drag pins the height
    var HEADER_H = 46;
    var clamped = Math.max(MIN_PANEL_HEIGHT, Math.min(height + HEADER_H, maxPanelHeight()));
    currentPanelHeight = clamped;
    setWidgetSize();
  }

  // §5 focus: advisory. Bring the panel forward / keep it open on a focus request.
  function handleFocus(focus) {
    if (typeof focus !== 'boolean') return;
    if (focus && !isOpen) { openWidget(); }
  }

  // §5 a11y: mirror the assistant status into the parent aria-live region as
  // textContent — NEVER HTML (no markup injection from frame content).
  function handleA11y(liveRegion, politeness) {
    if (typeof liveRegion !== 'string' || liveRegion.length > 2000) return;
    if (politeness !== 'polite' && politeness !== 'assertive') return;
    a11yLive.setAttribute('aria-live', politeness);
    a11yLive.textContent = liveRegion;
  }

  // ---------------------------------------------------------------------------
  // CMS SEAM 4 of 4 — the EDIT-PERMISSION ORACLE and the IN-PLACE REFRESH SINK.
  //
  // Best-effort re-check that the current user may edit the canonical resource
  // (§6f step 1), then a refresh of the CMS's OWN view of it. The RULE is shared
  // and CMS-independent: deny ONLY on an explicit `false`, and defer to the
  // SERVER-side authorization on anything unresolved — the field WRITE was already
  // performed AND permission-checked server-side by the CMS MCP integration
  // (#1214), and this client gate only guards a refresh of the person's OWN
  // already-open resource. Treating "unknown" as a deny would make the
  // (non-mutating) refresh never fire on first use.
  //
  // Only the ORACLE differs. WordPress has a synchronous-ish client capability
  // oracle in core-data `canUser`; Drupal exposes no equivalent, so an explicit
  // per-node deny may be advertised through the settings broker instead.
  // ---------------------------------------------------------------------------
  function currentUserMayEdit(ctx) {
    try {
      if (CMS === 'wordpress') {
        if (window.wp && window.wp.data && window.wp.data.select && ctx.resourceType && ctx.resourceId) {
          var coreSel = window.wp.data.select('core');
          if (coreSel && typeof coreSel.canUser === 'function') {
            // WordPress core-data `canUser` object-entity form (kind/name/id) — the
            // 4-positional `('update','postType',type,id)` form is NOT a valid
            // signature (it would silently return undefined, making the deny branch
            // dead). `canUser` is a TRI-STATE that resolves ASYNCHRONOUSLY: the
            // first synchronous read is `undefined` while it resolves. So deny ONLY
            // on an explicit `false`; on `true` OR still-resolving `undefined`,
            // defer to the SERVER-side write authorization.
            var can = coreSel.canUser('update', {
              kind: 'postType',
              name: ctx.resourceType,
              id: ctx.resourceId,
            });
            if (can === false) return false;
          }
        }
        return true;
      }
      if (config.currentUserMayEditNode === false) { return false; }
    } catch (_) {}
    return true;
  }

  // In-place draft refresh — NO widget-constructed content-API egress and NO page
  // reload (#1214: the field-apply already happened server-side through the CMS
  // MCP integration; this only refreshes the editor's view of the canonical
  // resource so the applied draft shows).
  //
  // WordPress has a client entity store, so the refresh is an invalidation in the
  // CMS's OWN data layer. Drupal node edit forms are server-rendered and have no
  // such store, so the refresh is a same-document CustomEvent the module's
  // (optional) edit-form integration listens for; if nothing is listening it is a
  // harmless no-op. The event carries ONLY the non-secret resource disambiguators
  // — never a token, never content — and never triggers a reload or a request.
  function refreshCurrentDraft(ctx) {
    try {
      if (CMS === 'wordpress') {
        if (window.wp && window.wp.data && window.wp.data.dispatch && ctx.resourceType && ctx.resourceId) {
          var coreDispatch = window.wp.data.dispatch('core');
          if (coreDispatch && typeof coreDispatch.invalidateResolution === 'function') {
            coreDispatch.invalidateResolution('getEntityRecord', ['postType', ctx.resourceType, ctx.resourceId]);
            return true;
          }
        }
        return false;
      }
      if (typeof CustomEvent === 'function' &&
          document && typeof document.dispatchEvent === 'function') {
        document.dispatchEvent(new CustomEvent('cinatra:content-applied', {
          detail: {
            instanceId:   ctx.instanceId || '',
            resourceId:   ctx.resourceId || '',
            resourceType: ctx.resourceType || '',
          },
        }));
        return true;
      }
    } catch (_) {}
    return false;
  }

  // §5/§6e/§6f apply_intent: the payload carries an UNTRUSTED SELECTOR only (one of
  // proposalId/changeSetId) + a fixed viewType. NO content, NO tool call. The
  // parent (1) re-checks edit permission, (2) uses its OWN canonical resource,
  // (3) the correlationId binding already proves the signal belongs to this
  // established thread/instance, (4) dedups against a bounded LRU, THEN does the
  // in-place draft refresh. The selector id is used ONLY as the LRU key — never as
  // a fetch selector, never egressed (#1214).
  function handleApplyIntent(d) {
    if (APPLY_INTENT_VIEW_TYPES.indexOf(d.viewType) === -1) return;
    // Exactly one selector must be PRESENT — matching the core presence-XOR schema
    // (`(proposalId != null) !== (changeSetId != null)`). A message carrying BOTH
    // keys (even if one is an empty string) or NEITHER is rejected; presence, not
    // value validity, decides the XOR so an empty-but-present field can't slip a
    // both-present message through.
    var proposalPresent = d.proposalId !== undefined && d.proposalId !== null;
    var changeSetPresent = d.changeSetId !== undefined && d.changeSetId !== null;
    if (proposalPresent === changeSetPresent) return;
    var selectorId = proposalPresent ? d.proposalId : d.changeSetId;
    // The present selector must still be a sane bounded non-empty string.
    if (typeof selectorId !== 'string' || selectorId.length === 0 || selectorId.length > 200) return;

    var ctx = buildContentContext();               // the parent's OWN canonical resource
    if (!currentUserMayEdit(ctx)) return;          // fail closed on explicit deny

    // Bounded LRU dedup per correlationId (a re-emitted apply must be idempotent).
    var lruKey = (proposalPresent ? 'p:' : 'c:') + selectorId;
    if (appliedLru.indexOf(lruKey) !== -1) return;
    appliedLru.push(lruKey);
    if (appliedLru.length > APPLY_LRU_MAX) { appliedLru.shift(); }

    refreshCurrentDraft(ctx);
    a11yLive.setAttribute('aria-live', 'polite');
    a11yLive.textContent = 'The assistant applied changes to this content.';
  }

  // Post-context uplink dispatch (§5): require an established correlationId + a
  // monotonic seq for the iframe->parent direction, then route the closed set.
  // Shared by BOTH transports so a port-delivered and a window-delivered uplink
  // pass the identical envelope gate and dispatch.
  function dispatchUplink(d) {
    if (!contextSent) return;
    if (!validUplinkEnvelope(d)) return;
    if (d.type === MSG.resize) { handleResize(d.height); return; }
    if (d.type === MSG.focus) { handleFocus(d.focus); return; }
    if (d.type === MSG.a11y) { handleA11y(d.liveRegion, d.politeness); return; }
    if (d.type === MSG.applyIntent) { handleApplyIntent(d); return; }
    // Unknown type: dropped (the set is closed).
  }

  // THE GUARD RUNS INBOUND TOO (cinatra#2674).
  //
  // "No credential crosses this boundary" is a claim about BOTH directions, and
  // the inbound half is not hypothetical: the FRAME is the one party that holds a
  // `cwu_`/`cit_`, and an uplink is a place a bug could put one — an
  // `a11y.liveRegion` string, say, which this parent writes straight into the CMS
  // page's live region. That would leave a person's bearer sitting in the CMS DOM,
  // which is the exact possession this slice exists to remove.
  //
  // So every inbound envelope is scanned before any field of it is read, on both
  // transports, and BEFORE the seq gate can be spent on it. A match is DROPPED
  // SILENTLY. Silently on purpose: a warning that named or echoed the offending
  // message would copy the credential into a console and from there into a support
  // paste, turning a containment control into a disclosure.
  function inboundIsClean(d) {
    return !containsCredentialShapedValue(d);
  }

  // §12b PORT path — steady-state uplinks over the entangled port. NO origin/
  // source recheck: the port was transferred to us on the origin+source-gated
  // READY and is document-bound (a same-origin replacement frame is a fresh realm
  // that never inherits the entangled endpoint), so its provenance IS the origin
  // guarantee — a NARROWING, not a loosening. READY never arrives on the port (it
  // is the window message that CARRIED this port), so only uplinks are handled.
  function onPortMessage(event) {
    if (!contextSent || activeTransport !== 'port') return;
    var d = event.data;
    // BEFORE the shape check, not after it. "Before any field is read" has to be
    // literal or it is not a boundary: reading `d.type` first is still a read of
    // the envelope, and the guard's whole job is to be the first thing that
    // touches it.
    if (!inboundIsClean(d)) return;
    if (!d || typeof d !== 'object' || typeof d.type !== 'string') return;
    dispatchUplink(d);
  }

  // The single inbound WINDOW bridge listener — origin + source-window bound.
  // Attached when the iframe mounts. It carries the READY (which transfers the
  // §12b port) and, in WINDOW mode only, the post-context uplinks.
  function onBridgeMessage(event) {
    // (§6a) strict origin, BEFORE schema.
    if (event.origin !== cinatraOrigin) return;
    // (§6a-2) source-window binding, BEFORE schema — a sibling frame on the same
    // origin must never drive this bridge. Nullish source never matches.
    if (!frameWindow || event.source !== frameWindow) return;

    var d = event.data;
    // Inbound credential guard, before ANY field is read — including READY's, so
    // a nonce carrying a bearer shape never reaches the echo that would put it
    // back on the wire. It runs BEFORE the shape check for the same reason: a
    // `typeof d.type` test is itself a read of the envelope, and "before any
    // field is read" has to be literal to be a boundary.
    if (!inboundIsClean(d)) return;
    if (!d || typeof d !== 'object' || typeof d.type !== 'string') return;

    if (d.type === MSG.ready) {
      // §4 READY → CONTEXT, released synchronously in this same message task —
      // not because a credential could be misdelivered any more (there is none),
      // but because a message with no await in front of it has no interleaving to
      // reason about at all.
      if (!isValidReady(d)) return;
      // A READY on an already-served frame that REPLAYS the nonce we answered is
      // ignored outright — that is the property the single-context latch was
      // really protecting, and the one an attacker could try.
      if (contextSent && d.nonce === frameNonce) return;
      // §12b select the transport from the port the frame transferred on this
      // (origin+source-gated) READY. A transferred port -> PORT MODE. NO port
      // under `requirePort` -> FAIL CLOSED doing NOTHING AT ALL (no state
      // mutation, no send), so the window transport cannot be selected by
      // stripping the transferred port. NO port without `requirePort` -> WINDOW
      // MODE: the origin-pinned window transport.
      //
      // The protocol transfers EXACTLY ONE endpoint. A READY carrying more is not
      // a frame speaking this protocol, so it is refused rather than silently
      // reduced to its first port.
      var ports = event.ports;
      if (ports && ports.length > 1) return;
      var transferredPort = (ports && ports.length === 1) ? ports[0] : null;
      if (!transferredPort && requirePort) return;
      // THE EPOCH COUNT IS BOUNDED. The epoch reset below
      // treats a NEW nonce as a replacement document, and the parent cannot
      // verify that claim: an iframe that simply keeps minting fresh nonces
      // without ever navigating would be handed a fresh context every time,
      // turning the reload-recovery path into unbounded parent work driven by the
      // frame. The recovery a real reload needs is a handful of epochs over a page
      // lifetime, so a generous ceiling closes the manufactured-reload case at a
      // cost a genuine frame is very unlikely to meet. STATED PRECISELY, because
      // "costs a genuine frame nothing" would be too strong: the ceiling counts
      // REAL replacement documents too, so a frame that legitimately reloaded 64
      // times on one long-lived CMS page would find the 65th ignored. That is a
      // bounded availability trade, and the remedy is the page reload that was the
      // only remedy before the epoch reset existed at all. A same-nonce replay
      // costs nothing — it is refused before it reaches here.
      if (contextSent && bridgeEpochs >= MAX_BRIDGE_EPOCHS) return;
      // EVERY CHECK ON THIS READY HAS NOW PASSED, so it is safe to retire the
      // previous epoch. The order matters and is the whole point: a malformed
      // READY (bad version, bad nonce, bad seq, two ports, no port under
      // requirePort) must NOT be able to tear down an established session on its
      // way to being refused — that would turn a rejected message into a denial
      // of service. `isValidReady` has already proven `seq` is a non-negative
      // integer, and the reset clears the gate, so the acceptance below cannot
      // fail after it.
      if (contextSent) { resetBridgeEpoch(); }
      // Seed the iframe->parent monotonic gate with READY's seq (§6c); post-
      // context uplinks must strictly increase from it (whichever transport they
      // then ride).
      if (!acceptInboundSeq(d.seq)) return;
      // Bind the chosen transport. In PORT mode the context rides ONLY the
      // retained port; in WINDOW mode event.source === frameWindow was verified
      // above, so it posts to the exact document that sent READY.
      if (transferredPort) {
        activePort = transferredPort;
        activeTransport = 'port';
        activePort.addEventListener('message', onPortMessage);
        activePort.start();
      } else {
        activeTransport = 'window';
      }
      // Set the one-context latch BEFORE posting so a re-entrant delivery cannot
      // double-send.
      //
      // A REFUSED SEND IS NOT RETRIED, and that is the point. `sendToFrame`
      // refuses a payload carrying a credential-shaped value; retrying would
      // recompose the same selectors from the same page and refuse again, forever.
      // The latch therefore STAYS SET on a refusal: exactly one attempt per frame
      // DOCUMENT, no storm. The frame keeps drawing its own neutral pre-context
      // state, and the person is never shown a CMS-side error about it. A frame
      // that RELOADS is a different document and gets its own single attempt
      // through the epoch reset above — a new document is not a retry.
      contextSent = true;
      if (!sendToFrame(buildEmbedContext(d.nonce))) {
        console.warn('[cinatra] the assistant frame was not given its context; reload the page to try again');
      }
      return;
    }

    // Post-context uplinks. In PORT mode they ride the entangled port
    // (onPortMessage); a window-delivered uplink is IGNORED so the transport
    // cannot be split/downgraded afterwards — and it is dropped here WITHOUT
    // touching the seq gate.
    if (!contextSent || activeTransport !== 'window') return;
    dispatchUplink(d);
  }

  // TEST-ONLY render-parity seam carrier (cinatra#1998 (c), epic #1216 S6). The
  // Cinatra render-parity E2E frames THIS widget's `/embed/assistant` iframe and
  // needs the deterministic corpus-render seam params (`parityThread` /
  // `parityTheme`, cinatra#1998 (b)) to ride the iframe src the CMS builds — the
  // harness cannot reach into the fixed src otherwise. This reads a NAMESPACED
  // signal the test stages on the host admin page — a `window.__cinatraParitySeam`
  // global (STORAGE-FREE: the widget persists nothing — the iframe owns storage —
  // so this trips no web-storage invariant), with a same-named query param as a
  // fallback. PRODUCTION never stages it, so nothing is appended and the src is
  // BYTE-IDENTICAL to before. It is doubly inert in prod: even a forged signal is
  // a no-op because the Cinatra server IGNORES `parityThread` unless its
  // server-only `EMBED_PARITY_SEAM` gate is on (off in prod) — the seam is
  // server-gated, so this can NEVER inject content or bypass auth in production.
  // Carries NO credential (only the two non-secret render-parity disambiguators),
  // exactly like instanceId/assistant.
  //
  // Returns the RAW values, not an encoded suffix: percent-encoding a value
  // destroys the token boundary the credential guard looks for (`"x cnx_…"`
  // becomes `"x%20cnx_…"`, whose preceding character is a digit), so every
  // component must be scanned BEFORE it is encoded. The caller composes and
  // encodes; this function only reads.
  function embedParitySeamValues() {
    var seam = { thread: '', theme: '' };
    try {
      // 1) A namespaced global the harness stages (survives host-page URL
      //    rewrites; storage-free so the non-disclosure invariant holds).
      var g = window.__cinatraParitySeam;
      if (g && typeof g === 'object') {
        seam.thread = typeof g.thread === 'string' ? g.thread : '';
        seam.theme = typeof g.theme === 'string' ? g.theme : '';
      }
      // 2) Fallback: a namespaced query param on the host admin URL.
      if (!seam.thread && window.location && window.location.search && window.URLSearchParams) {
        var q = new URLSearchParams(window.location.search);
        seam.thread = q.get('cinatra_parity_thread') || '';
        seam.theme = q.get('cinatra_parity_theme') || '';
      }
      if (seam.theme !== 'github-dark' && seam.theme !== 'github-light') {
        seam.theme = '';
      }
    } catch (_) {
      return { thread: '', theme: '' };
    }
    return seam;
  }

  // Build the sandboxed embed iframe and attach the bridge listener. The src is
  // the Cinatra-served `/embed/assistant` route carrying only the NON-SECRET
  // disambiguators (instanceId, assistant). There is no credential to keep out of
  // this URL any more — this shell holds none — and none is put there.
  //
  // THE SANDBOX GREW BY EXACTLY TWO TOKENS AT PROTOCOL 2, AND IT HAD TO
  // (cinatra#2674). The sign-in is now the FRAME's: it calls `window.open()` on
  // the hosted sign-in URL. A sandboxed frame without `allow-popups` cannot open a
  // window at all — `window.open` returns null, the frame reports `popup_blocked`,
  // and NOBODY CAN EVER SIGN IN. And a popup that merely inherits this sandbox is
  // equally dead: it would carry no `allow-forms` and no top-level navigation, so
  // the hosted sign-in could neither take input nor complete its redirect. Hence
  // BOTH tokens:
  //   * allow-popups                     — the frame may open the window;
  //   * allow-popups-to-escape-sandbox   — that window is an ORDINARY top-level
  //     Cinatra document, which is the entire point: its session cookie is
  //     FIRST-PARTY there, so the ceremony works in browsers that block
  //     third-party cookies outright.
  //
  // WHAT THIS DOES NOT GRANT, and why the widening is narrow. The frame itself
  // still gets NO top-navigation, NO forms, NO modals, NO downloads and NO
  // pointer-lock. The escape applies to the window the frame opens, not to the
  // frame. And the marginal capability is small: this document is Cinatra's own,
  // served from the configured instance origin, and it ALREADY holds
  // `allow-same-origin` + `allow-scripts` — it can already run its own code
  // against its own origin. What it gains is the ability to open a top-level
  // window, which browsers render with a visible address bar, on a user gesture.
  // The parity gate requires these two as a SET EQUALITY, so both a silent removal
  // (which would break sign-in) and a silent widening are red.
  function mountBridgeIframe() {
    if (iframeEl || frameRefused) return;
    var ctx = buildContentContext();
    // `cms.instanceId` is REQUIRED, non-empty and <= 200 UTF-16 code units in the
    // protocol-2 schema, and it must agree with the `?instanceId` this shell puts
    // in the frame URL. Out of range, the frame would be pointed at nothing and
    // would reject the context on arrival, so refuse to frame it at all — once —
    // and say so in one actionable line rather than framing a surface that cannot
    // work. The launcher chrome stays; the site owner fixes the setting and
    // reloads.
    var instanceId = boundedSelector(ctx.instanceId, SELECTOR_MAX.instanceId);
    if (!instanceId) {
      frameRefused = true;
      console.warn('[cinatra] the agent instance id is missing or out of range; the assistant was not started');
      return;
    }
    // THE FRAME URL IS AN OUTBOUND PAYLOAD TOO. The bridge guard covers the
    // postMessage; it cannot cover this, because the src is composed from config
    // and from the render-parity seam and then LEAVES THE PAGE AS AN HTTP REQUEST
    // — where it also lands in history, in an access log and in a referrer.
    //
    // THE SCAN RUNS ON THE RAW COMPONENTS, BEFORE ENCODING. Scanning only the
    // finished URL is not enough: encodeURIComponent destroys the very token
    // boundary the guard matches on, so `"x cnx_…"` arrives as `"x%20cnx_…"` —
    // preceded by a digit — and slips past. The composed string is scanned as
    // well, but the raw components are the check that counts.
    var seam = embedParitySeamValues();
    var rawParts = [
      cinatraUrl,
      instanceId,
      EMBED_ASSISTANT,
      seam.thread,
      seam.theme,
    ];
    var src = cinatraUrl + '/embed/assistant' +
      '?instanceId=' + encodeURIComponent(instanceId) +
      '&assistant=' + encodeURIComponent(EMBED_ASSISTANT) +
      (seam.thread ? '&parityThread=' + encodeURIComponent(seam.thread) : '') +
      (seam.thread && seam.theme ? '&parityTheme=' + encodeURIComponent(seam.theme) : '');
    // A URL that fails either check means the frame is NOT MOUNTED at all, rather
    // than a request going out with a bearer in the query string. The fallback
    // chrome stays visible, which is the honest outcome: something is
    // misconfigured badly enough that the assistant must not start.
    if (containsCredentialShapedValue(rawParts) || containsCredentialShapedValue(src)) {
      frameRefused = true;
      console.warn('[cinatra] refusing to frame the assistant: the embed URL carries a credential-shaped value');
      return;
    }
    iframeEl = document.createElement('iframe');
    iframeEl.className = 'cw-frame';
    iframeEl.setAttribute('title', 'Cinatra assistant');
    iframeEl.setAttribute(
      'sandbox',
      'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox'
    );
    iframeEl.setAttribute('referrerpolicy', 'no-referrer');
    iframeEl.setAttribute('allow', '');
    // Keep the captured frame window current across loads (source-window binding +
    // outbound posts target exactly this frame).
    iframeEl.addEventListener('load', function () {
      frameWindow = iframeEl.contentWindow;
    });
    frameHost.appendChild(iframeEl);
    // contentWindow is available synchronously once appended; set it now so a READY
    // that races the load event is still source-bound.
    frameWindow = iframeEl.contentWindow;
    window.addEventListener('message', onBridgeMessage);
    iframeEl.setAttribute('src', src);
  }

  // NOTE: the frame teardown that used to live here is gone with the thing that
  // called it. Under protocol 1 the shell had to destroy the frame whenever the
  // per-user token expired or the person had to sign in again, because a frame
  // without a fresh credential from the parent was a dead frame. The frame's
  // session is now its own: it re-authenticates in place, and the parent has no
  // authentication event to react to. One mounted frame per page, for the life of
  // the page.
  //
  // …but the frame's DOCUMENT can still be replaced under that one element — the
  // frame reloads itself, and at protocol 2 a reload runs the ceremony again. The
  // replacement document announces itself with a FRESH READY carrying a FRESH
  // nonce, and under a plain single-context latch the parent would ignore it
  // forever: the widget would sit at "waiting for the host" until the whole page
  // was reloaded, and the old entangled port would leak.
  //
  // So a READY whose nonce differs from the one already served starts a NEW EPOCH:
  // the previous port is closed, every per-document binding is cleared, and the
  // new document gets its own correlationId and context message. A REPLAY of the
  // same nonce is still ignored — that is the property the latch was really
  // protecting, and it is the one an attacker could try. Re-serving a context
  // message is safe in a way re-serving a bootstrap never was: it carries no
  // credential, and the frame burns its own single-use nonce gate, so a second
  // context on the SAME document is refused at the far end anyway.
  function resetBridgeEpoch() {
    bridgeEpochs++;
    if (activePort) {
      try { activePort.removeEventListener('message', onPortMessage); } catch (_) {}
      try { activePort.close(); } catch (_) {}
    }
    activePort = null;
    activeTransport = null;
    frameNonce = null;
    correlationId = null;
    contextSent = false;
    inboundSeqLast = null;
    outboundSeqLast = null;
    appliedLru = [];
  }

  // ---------------------------------------------------------------------------
  // Open / collapse — circle↔widget swap
  //
  // The frame is mounted LAZILY, on the first open. That keeps a third-party
  // iframe off every admin page load while still tying the mount to a plain user
  // gesture; from then on the frame persists across open/collapse so the
  // conversation (and the person's frame-held session) survives closing the panel.
  // ---------------------------------------------------------------------------
  function openWidget() {
    isOpen = true;
    circle.style.zIndex = '9999990';
    setWidgetSize();
    cwWidget.style.display = 'block';
    mountBridgeIframe();
  }

  function collapseWidget() {
    isOpen = false;
    cwWidget.style.display = 'none';
    circle.style.zIndex = '';
  }

  // ---------------------------------------------------------------------------
  // Event wiring
  // ---------------------------------------------------------------------------
  circle.addEventListener('click', function(e) {
    if (circleDragMoved) { circleDragMoved = false; e.stopPropagation(); return; }
    if (isOpen) { collapseWidget(); } else { openWidget(); }
  });
  closeBtn.addEventListener('click', function() { collapseWidget(); });

  // NOTE (cinatra#2674): there is deliberately NO second window 'message'
  // listener here. Protocol 1 kept one for the hosted sign-in popup, because the
  // popup posted the authorization code back to THIS page and this page redeemed
  // it. The frame now opens that popup itself and the return step posts to
  // `window.location.origin` — the frame's own origin — so a CMS page listening
  // for it receives nothing, whatever it claims. The only inbound listener this
  // shell installs is `onBridgeMessage`, bound to the frame.

  document.addEventListener('click', function(e) {
    if (!isOpen) return;
    var path = e.composedPath ? e.composedPath() : [];
    for (var p = 0; p < path.length; p++) { if (path[p] === rootEl) return; }
    collapseWidget();
  });

  // ---------------------------------------------------------------------------
  // Resize: drag top-left corner to adjust width (left) and panel height (up). A
  // manual drag pins the height (disables the iframe-driven auto-grow).
  // ---------------------------------------------------------------------------
  var resizeDragging = false;
  var resizeStartX = 0, resizeStartY = 0;
  var resizeStartWidth = 0, resizeStartPanelH = 0;

  resizeEl.addEventListener('mousedown', function(e) {
    e.preventDefault();
    e.stopPropagation();
    resizeDragging = true;
    resizeStartX = e.clientX;
    resizeStartY = e.clientY;
    resizeStartWidth = currentWidth;
    resizeStartPanelH = currentPanelHeight;
  });

  document.addEventListener('mousemove', function(e) {
    if (circleDragging) {
      var dx = e.clientX - circleDragStartX;
      var dy = e.clientY - circleDragStartY;
      if (!circleDragMoved && (Math.abs(dx) >= CIRCLE_DRAG_THRESHOLD || Math.abs(dy) >= CIRCLE_DRAG_THRESHOLD)) {
        circleDragMoved = true;
        circle.style.cursor = 'grabbing';
      }
      if (circleDragMoved) {
        var newLeft = circleDragStartLeft + dx;
        var newTop = circleDragStartTop + dy;
        var clamped = clampCirclePos(newLeft, newTop);
        applyCirclePos(clamped.left, clamped.top);
      }
    }
    if (!resizeDragging) return;
    var dw = resizeStartX - e.clientX; // drag left = wider
    var dh = resizeStartY - e.clientY; // drag up = taller
    userResizedPanel = true;
    currentWidth = Math.max(320, Math.min(window.innerWidth - 48, resizeStartWidth + dw));
    currentPanelHeight = Math.max(MIN_PANEL_HEIGHT, Math.min(maxPanelHeight(), resizeStartPanelH + dh));
    setWidgetSize();
  });

  document.addEventListener('mouseup', function() {
    if (circleDragging) {
      circleDragging = false;
      circle.style.cursor = '';
    }
    resizeDragging = false;
  });

  // Synchronous mount construction is complete: mark mounted (this hides the
  // fallback chrome). Set LAST so any throw above leaves the fallback visible.
  rootEl.dataset.cinatraMounted = 'true';

  } // end mountWidget()

  // ---------------------------------------------------------------------------
  // Boot: mount UNCONDITIONALLY. Both handshakes this shell used to run are gone —
  // the AG-UI capability negotiation moved into the /embed/assistant iframe, and
  // so did the sign-in (cinatra#2674) — so there is nothing left to gate the mount
  // on. The always-visible fallback button remains until data-cinatra-mounted is
  // set at the end of synchronous mount construction, and the frame itself is not
  // mounted until the panel is first opened.
  // ---------------------------------------------------------------------------
  mountWidget();

})();
