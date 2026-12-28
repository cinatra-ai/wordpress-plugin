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
  // Expanded:  .cw-widget (panel), same anchor: it takes the place of the
  //            circle, which is not displayed then. The conversation body is the
  //            mounted <iframe>; the textarea/submit live INSIDE the iframe.
  //            Drag the top-left corner (.cw-resize) to resize width + panel height.
  // ---------------------------------------------------------------------------
  //
  // PRIMITIVES: each part of the chrome that is a primitive of the default
  // theme takes the values of that primitive (gate 0f):
  //   - the launcher is the outline icon Button: a 1px border, the
  //     background colour (the frame role). The round shape is new: the
  //     theme has no floating action button. New: 60px
  //     with a 28px mark, 24px from the bottom and the right, with its shadow
  //     (0 4px 16px, black at 18%);
  //   - the panel is the Popover surface: the 2xl radius (18px) and the large
  //     shadow. Its edge is the Popover ring, the foreground at 5% (the edge
  //     role), drawn as an opaque 1px border; every other edge keeps the
  //     border role;
  //   - the close control is the ghost icon Button, size icon-sm (28px, a 1px
  //     transparent border): the foreground, at rest and on hover. Its hover
  //     ground is the hover-header role: the header ground equals the
  //     ghost hover ground (in retro light the two are 1.03:1 apart, which
  //     does not show either), so the close hovers as the secondary Button on a
  //     muted ground (the ground mixed with 5% foreground). Its glyph is the X of the Toast close: an inline SVG, 13px,
  //     in currentColor;
  //   - the focus of the launcher and the close control is the focus of Input
  //     and Button: a border in the ring colour (the ring role) and a 3px halo
  //     of the ring at 30%, drawn as the outline. The halo is composited over
  //     the ground it sits on: the page (the ring-halo role) for the launcher,
  //     the header (the ring-halo-header role) for the close control.
  // The header and the frame are parts of the widget, not primitives.
  //
  // COLOURS: each theme colour is a custom property of the widget theme
  // (`--cinatra-widget-*`). The colour literals of this script are the stock
  // dark values of the dark rule (see DARK HOST PAGE), the stock neutral
  // light values of four optional roles (ring #44657f, ring-halo #c7d1d9,
  // edge #f3f3f3, ring-halo-header #c0cad2) as their
  // fallbacks, and the black of the panel and launcher
  // shadows (`rgba(0,0,0,0.1)` twice, `rgba(0,0,0,0.18)`). The shadow literals are the
  // only colour literals that are not a theme value. These four roles have
  // a literal fallback because a system colour gives no ring or edge that
  // reads on its ground, and an instance released before these roles sends
  // none: the chrome then keeps the values of the default theme.
  //
  // A GROUND AND ITS SIGN ARE ONE PAIR, from one source. The hover ground goes
  // with the hover ink (the launcher). The hover-header ground goes with the
  // foreground (the close control), because it is the header mixed with 5% of
  // the foreground. When the instance sends no hover-header, the browser mixes
  // it from the header and the foreground in use, so both still come from the
  // theme, or both from the fallback. A browser without color-mix() draws no
  // hover ground there.
  //
  // The CMS server reads the theme of the instance and prints the properties
  // on the host element; a custom property inherits into the shadow tree
  // (`all: initial` does not reset it). When the properties are absent, the fallback is a CSS system
  // colour, in matched pairs (Canvas with CanvasText, ButtonFace with
  // ButtonText). The browser makes no request for the theme.
  //
  // DARK HOST PAGE (cinatra#3967, cinatra#6718): the chrome follows the colour
  // scheme that the browser reports to the host page (prefers-color-scheme).
  // When dark is preferred, the rule at the end of this sheet sets the same
  // properties on the two top-level boxes of the shadow tree to the dark values
  // of the instance. The CMS server prints those as `--cinatra-widget-dark-*`
  // on the host element (widget theme format 2), and they inherit into the
  // shadow tree like the light ones. The rule also sets the muted ink, which
  // only the fallback style sheet reads: it holds the stock dark values of
  // both. When the instance sends no dark value
  // (format 1, or no theme), each role falls back to the dark value of the
  // default theme (the stock shadcn neutral pack, `.dark`, composited to opaque
  // the same way the instance composites its values). Only hover-header has no
  // value there: the close control then mixes it from the dark header and the
  // dark foreground, as in light. A property declared on
  // an element wins over the value it would inherit from the host element, so
  // no `!important` is needed. Only CSS switches the mode; the script sets no
  // colour and needs no matchMedia listener.
  var style = document.createElement('style');
  style.textContent = [
    ':host { all: initial; }',

    /* Type: the font of the default theme. The CMS declares its @font-face in
       document scope (see WEBFONT POLICY below); a shadow root uses it. */
    '.cw-circle, .cw-widget { font-family: Geist, system-ui, sans-serif; }',

    /* Collapsed logo circle. */
    '.cw-circle {',
    '  position: fixed; bottom: 24px; right: 24px;',
    '  width: 60px; height: 60px; border-radius: 9999px;',
    '  box-shadow: 0 4px 16px rgba(0,0,0,0.18);',
    '  background-color: var(--cinatra-widget-frame, ButtonFace);',
    '  color: var(--cinatra-widget-logo, ButtonText);',
    '  border: 1px solid var(--cinatra-widget-launcher-border, ButtonBorder); cursor: pointer;',
    '  display: flex; align-items: center; justify-content: center;',
    '  transition: background 0.15s; z-index: 10000000;',
    '  touch-action: none;',
    '}',
    '.cw-circle svg { width: 28px; height: 28px; }',
    '.cw-circle:hover { background-color: var(--cinatra-widget-hover, ButtonFace); color: var(--cinatra-widget-hover-foreground, ButtonText); }',
    '.cw-circle:focus-visible { border-color: var(--cinatra-widget-ring, #44657f); outline: 3px solid var(--cinatra-widget-ring-halo, #c7d1d9); outline-offset: 0; }',

    /* Expanded widget: position:fixed container. It opens at 580 by 460px in
       the place of the launcher, 24px from the right and the bottom (new), and
       never runs past the viewport: at most the viewport less 24px on each
       side. The height takes the smaller of two values, so that the header with
       the close control stays on the screen of a phone: 100vh is too high when
       the phone shows its address bar, and 100% is too high when the page is
       wider than the phone. This rule does not know the on-screen keyboard, so
       fitPanel() below narrows it to the part of the page that shows. */
    '.cw-widget {',
    '  position: fixed; bottom: 24px; right: 24px;',
    '  max-width: calc(100vw - 48px); max-height: min(100% - 48px, 100vh - 48px);',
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
    '  border: 1px solid var(--cinatra-widget-edge, #f3f3f3); border-radius: 18px;',
    '  box-shadow: 0 10px 15px -3px rgba(0,0,0,0.1), 0 4px 6px -4px rgba(0,0,0,0.1);',
    '  display: flex; flex-direction: column; overflow: hidden;',
    '  z-index: 1;',
    '}',

    /* Panel header */
    '.cw-panel-header {',
    '  padding: 12px 16px; border-bottom: 1px solid var(--cinatra-widget-border, ButtonBorder);',
    '  display: flex; align-items: center; justify-content: space-between;',
    '  background-color: var(--cinatra-widget-header, Canvas); flex-shrink: 0;',
    '}',
    /* The decided horizontal lockup: the mark and the wordmark box at one
       height (14px), the gap between the boxes 0.328 of it (4.59px). */
    '.cw-header-left { display: flex; align-items: center; gap: 4.59px; color: var(--cinatra-widget-logo, CanvasText); }',
    '.cw-wordmark { display: block; color: var(--cinatra-widget-foreground, CanvasText); }',
    '.cw-close {',
    '  background: none; border: 1px solid transparent; box-sizing: border-box; cursor: pointer;',
    '  width: 28px; height: 28px; padding: 0; border-radius: 18px;',
    '  color: var(--cinatra-widget-foreground, CanvasText);',
    '  display: flex; align-items: center; justify-content: center; flex-shrink: 0;',
    '}',
    '.cw-close:hover { background-color: var(--cinatra-widget-hover-header, color-mix(in oklch, var(--cinatra-widget-header, Canvas), var(--cinatra-widget-foreground, CanvasText) 5%)); }',
    '.cw-close:focus-visible { border-color: var(--cinatra-widget-ring, #44657f); outline: 3px solid var(--cinatra-widget-ring-halo-header, #c0cad2); outline-offset: 0; }',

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

    /* Dark host page: the dark values of the instance, else of the default
       theme (see COLOURS). */
    '@media (prefers-color-scheme: dark) {',
    '  .cw-circle, .cw-widget {',
    '    --cinatra-widget-surface: var(--cinatra-widget-dark-surface, #171717);',
    '    --cinatra-widget-foreground: var(--cinatra-widget-dark-foreground, #fafafa);',
    '    --cinatra-widget-border: var(--cinatra-widget-dark-border, #2e2e2e);',
    '    --cinatra-widget-header: var(--cinatra-widget-dark-header, #262626);',
    '    --cinatra-widget-muted-foreground: var(--cinatra-widget-dark-muted-foreground, #a1a1a1);',
    '    --cinatra-widget-hover: var(--cinatra-widget-dark-hover, #262626);',
    '    --cinatra-widget-hover-foreground: var(--cinatra-widget-dark-hover-foreground, #fafafa);',
    '    --cinatra-widget-frame: var(--cinatra-widget-dark-frame, #0a0a0a);',
    '    --cinatra-widget-launcher-border: var(--cinatra-widget-dark-launcher-border, #232323);',
    '    --cinatra-widget-logo: var(--cinatra-widget-dark-logo, #fafafa);',
    '    --cinatra-widget-ring: var(--cinatra-widget-dark-ring, #8fb0cc);',
    '    --cinatra-widget-ring-halo: var(--cinatra-widget-dark-ring-halo, #323c44);',
    '    --cinatra-widget-edge: var(--cinatra-widget-dark-edge, #222222);',
    '    --cinatra-widget-ring-halo-header: var(--cinatra-widget-dark-ring-halo-header, #464f58);',
    '    --cinatra-widget-hover-header: var(--cinatra-widget-dark-hover-header);',
    '  }',
    '}',
  ].join('\n');
  shadow.appendChild(style);

  // WEBFONT POLICY: the widget makes no font request of its own, on either host.
  // No font comes from a third party: a request to a font CDN would send the IP
  // address of every visitor there, and Drupal.org requires a module to be fully
  // local. The CMS ships the Geist variable font (SIL Open Font License 1.1)
  // inside the plugin or module and declares its @font-face in the fallback style
  // sheet, which the CMS loads in document scope from its own asset URL with the
  // widget (a font must be declared in document scope to work inside a shadow
  // root). The chrome names `Geist, system-ui, sans-serif`; when the font file
  // is absent, the system stack shows.

  // ---------------------------------------------------------------------------
  // SVG builders
  // ---------------------------------------------------------------------------
  var SVG_NS = 'http://www.w3.org/2000/svg';
  // The Cinatra mark and wordmark, ink only. The path data is the compact logo
  // file of the design system (relative commands, same geometry). The mark is a square of 192 units. The wordmark takes the
  // viewBox of its master (-5.9 -79 357.6 90.2) at the height of the mark, as
  // the decided horizontal lockup draws it: the flex row centres the two boxes,
  // and the C is 1/1.37 of the mark height.
  var LOGO_VIEWBOX = '0 0 192 192';
  var LOGO_MARK = 'M191.97 93.64l-.23-4.7-.46-4.69-.69-4.66-.92-4.62-1.15-4.57-1.37-4.51-1.58-4.44-1.81-4.35-2.01-4.26-2.22-4.16-2.42-4.04-2.62-3.92-2.81-3.78-2.99-3.64-3.16-3.5-3.33-3.33-3.5-3.16-3.64-2.99-3.78-2.81-3.92-2.62-4.04-2.42-4.16-2.22-4.26-2.01-4.35-1.81-4.44-1.58-4.51-1.37-4.57-1.15-4.62-.92-4.66-.69-4.69-.46-4.7-.23h-4.72l-4.7.23-4.69.46-4.66.69-4.62.92-4.57 1.15-4.51 1.37-4.44 1.58-4.35 1.81-4.26 2.01-4.16 2.22-4.04 2.42-3.92 2.62-3.78 2.81-3.64 2.99-3.5 3.16-3.33 3.33-3.16 3.5-2.99 3.64-2.81 3.78-2.62 3.92-2.42 4.04-2.22 4.16-2.01 4.26-1.81 4.35-1.58 4.44-1.37 4.51-1.15 4.57-.92 4.62-.69 4.66-.46 4.69-.23 4.7v4.72l.23 4.7.2 2.35.58 4.68.8 4.64 1.29 5.55 14.04-1.68 8.05-.69 5.38-.23 3.74-.03 3.63.07 4.18.22 5.97.57 6.47.97 4.67.93 10.54 2.4 6.4 1.29 8.74 1.52 6.66.95 9.11 1.01 6.86.51 6.97.29 4.67.06 4.73-.06 7.07-.31 7.08-.6 7.03-.91 4.72-.79 6.53-1.31 6.18-1.46 14.5-3.99 3.98-1.01 4.84-.99 3.92-.54.8-4.06.37-2.32.58-4.68.2-2.35.23-4.7zM41.21 107.44l4.38-42.73.34-2.23.52-2.19.67-2.03.98-2.25 1.28-2.25 1.44-1.96 1.5-1.62 1.59-1.35 1.86-1.22 1.85-.88 1.31-.46 1.26-.32 1.42-.23 1.33-.1 23.2-.01 1.14.07 1.17.19 1.83.56 1.33.68 1.51 1.13.89.94 1.01 1.52.58 1.38.28 1.17.21 1.79.39 1 .41.58.52.5.93.54.69.2.71.07 30.5.01 2.1.14 1.55.24 2.12.56 1.45.58 1.46.8 1.3.94 1.04.97 1.06 1.27.93 1.48.81 1.71.66 1.99.54 2.59 5.55 44.59-.15 1.12-.48 1.04-.76.84-.99.57-1.98.44-4.61.7-6.48.67-.73-.06-1.03-.35-.88-.64-.67-.86-.3-.67-.17-.8-4.83-38.62-.16-.71-.29-.66-.41-.6-.52-.5-.94-.55-.69-.21-.72-.07-27.56-.01-2.64-.24-2.11-.44-1.8-.56-1.74-.73-1.42-.74-1.77-1.16-1.91-1.6-1.25-1.32-1.1-1.43-1.41-2.36-.46-.59-.9-.68-.69-.29-.73-.15-6.96-.02-1.09.16-1 .47-.56.47-.47.56-.48 1-.14.72-4.35 42.43-.29 1.15-.56.94-.51.52-.61.41-.67.28-1.08.17-6.44-.55-6.07-.69-.71-.21-.66-.34-.58-.47-.47-.57-.36-.66-.21-.71zM10.25 139.16l2.22 4.16 1.19 2.03 1.23 2.01 2.62 3.92 1.38 1.91 2.9 3.71 3.08 3.57 1.6 1.73 3.33 3.33 1.73 1.6 3.57 3.08 3.71 2.9 1.91 1.38 3.92 2.62 2.01 1.23 2.03 1.19 4.16 2.22 2.11 1.03 4.31 1.91 2.19.88 4.44 1.58 2.24.72 4.54 1.25 4.6 1.04 2.32.43 4.66.69 2.34.26 2.35.2 4.7.23h4.72l4.7-.23 2.35-.2 2.34-.26 4.66-.69 4.62-.92 2.3-.55 4.54-1.25 4.47-1.48 2.21-.82 2.19-.88 4.31-1.91 2.11-1.03 4.16-2.22 4.04-2.42 1.97-1.29 1.95-1.33 3.78-2.81 1.84-1.47 3.57-3.08 1.73-1.6 3.33-3.33 3.16-3.5 1.52-1.8 2.9-3.71 1.38-1.91 2.62-3.92 2.42-4.04 1.13-2.07 2.58-5.21-11.93 3.32-6.32 1.61-7.16 1.59-6.96 1.3-7.91 1.14-5.47.58-7.92.56-7.82.24-7.65-.05-7.71-.32-7.67-.58-9.87-1.09-9.61-1.42-7.01-1.25-6.84-1.38-10.74-2.44-3.62-.72-5.33-.81-5.17-.49-4.81-.21-6.25.06-5.87.35-5.56.55-8.54 1.05z';
  var WORDMARK_VIEWBOX = '-5.9 -79 357.6 90.2';
  var WORDMARK = 'M81.66-56.05l.65-.11.62-.17.59-.22.56-.29.77-.53.5-.44.64-.72.37-.53.31-.55.25-.57.19-.59.13-.6.09-.98-.02-.67-.07-.64-.06-.32-.27-.89-.25-.57-.32-.55-.58-.77-.46-.47-.5-.43-.53-.37-.55-.31-.57-.25-.58-.19-.61-.13-.63-.07-.64-.01-.68.04-.66.11-.62.17-.58.22-.56.29-.52.34-.5.4-.46.45-.43.5-.2.26-.48.82-.25.57-.19.59-.18.92-.04.66.04.98.11.65.17.62.23.59.28.55.34.53.4.49.45.47.5.43.53.37.55.31.57.25.59.19.61.13.62.07.65.01zM40.21 1.12l1.92-.13 1.87-.22 1.81-.3 1.76-.38 1.52-.42 1.65-.55 1.76-.7 1.53-.72 1.46-.8 1.21-.75 1.49-1.06 1.08-.88 1.18-1.08 1.11-1.15 1.17-1.4.83-1.13.99-1.54.68-1.24.71-1.49.62-1.56.53-1.61.18-.68.09-.64-.02-.28-.15-.56-.29-.49-.19-.22-.21-.18-.5-.29-.55-.15-7.66-.02-.61.07-.51.2-.44.32-.36.42-.13.23-.51 1.46-.56 1.27-.79 1.38-.66.93-.89 1.04-1.01.95-1.28.99-1.05.67-1.29.68-1.55.63-1.45.46-1.38.32-1.76.28-1.69.15-1.78.05-2.57-.11-2.43-.32-2.28-.53-1.92-.65-2.21-1.03-1.65-1-1.73-1.32-1.59-1.54-1.43-1.71-1.23-1.87-1.06-2.03-.86-2.19-.72-2.53-.46-2.48-.27-2.64-.09-2.79.1-2.8.26-2.48.46-2.48.72-2.54.77-1.98 1.03-2.03 1.21-1.88 1.57-1.9 1.59-1.54 1.73-1.33 1.65-1 1.99-.94 2.36-.79 2.27-.51 2.22-.28 2.57-.11 1.92.05 1.55.14 1.61.25 1.69.39 1.46.47 1.38.57 1.12.57 1.22.75 1.29.99.85.79 1.04 1.19.78 1.12.67 1.2.56 1.29.51 1.48.14.24.16.22.4.37.48.26.53.14.34.02h7.31l.64-.08.53-.22.45-.35.19-.21.29-.49.09-.28.08-.56-.02-.29-.26-1.07-.53-1.62-.54-1.37-.69-1.49-.89-1.62-.88-1.36-.83-1.12-1.03-1.23-1.1-1.15-1.33-1.22-1.09-.88-1.48-1.05-1.39-.85-1.45-.78-1.53-.71-1.59-.63-1.47-.49-1.7-.47-1.92-.42-1.65-.27-2.02-.23-1.91-.12-1.98-.04-2.37.06-2.46.2-2.57.36-2.09.43-2.41.66-2.13.75-1.83.78-1.96 1-2.06 1.25-1.75 1.24-1.64 1.35-1.54 1.47-1.27 1.39-1.33 1.67-1.34 1.97-1.1 1.9-.98 1.99-.77 1.88-.73 2.17-.6 2.27-.5 2.54-.32 2.44-.19 2.53-.06 2.45.06 2.58.19 2.5.35 2.61.47 2.34.6 2.25.73 2.18.86 2.09.89 1.81 1.1 1.91 1.34 1.99 1.33 1.69 1.27 1.4 1.72 1.63 1.46 1.2 1.75 1.25 2.06 1.25 1.96 1 1.83.78 2.34.81 2.2.6 2.29.46 2.37.33 2.46.19 2.37.06zM220.56-41l.5.29.4.4.29.5.15.56.02 29.89.03.97.15 1.34.22 1.01.3.93.38.85.25.43.49.71.58.64.66.58.73.49.79.42.86.35 1.21.34.72.13 1.3.14.94.03h13.03l.36-.02.28-.06.53-.22.46-.35.34-.45.22-.53.06-.28.02-.36-.02-4.73-.15-.56-.13-.25-.34-.46-.22-.19-.24-.16-.53-.22-.64-.08-9.4-.02-.55-.14-.26-.13-.46-.35-.35-.46-.22-.53-.07-.57v-27.85l.07-.57.22-.53.35-.45.46-.35.26-.13.55-.15 8.15-.02.36-.02.28-.06.27-.09.5-.29.22-.18.34-.46.13-.26.15-.55.02-4.65-.02-.36-.06-.28-.09-.27-.29-.5-.18-.21-.22-.19-.5-.29-.27-.09-.28-.06-.36-.02-8.23-.02-.28-.05-.53-.22-.46-.35-.19-.22-.29-.5-.09-.27-.07-.57v-10.53l-.03-.36-.05-.28-.1-.27-.12-.26-.16-.24-.41-.4-.49-.29-.56-.15-.36-.02h-6.62l-.36.02-.28.06-.27.09-.5.29-.4.4-.16.24-.13.26-.15.55-.02 10.89-.07.57-.22.53-.35.46-.46.35-.53.22-.28.05-4.9.02-.36.02-.28.06-.53.22-.46.35-.34.45-.13.26-.15.55-.02.36.02 4.65.15.55.13.26.34.46.46.34.26.13.55.15 4.89.02.28.02zM99.73-38.42l.49.29.22.19.35.46.13.25.09.28.07.57v34.11l.08.64.22.53.16.24.41.4.49.29.56.15.36.02 7.14-.02.56-.15.25-.13.46-.35.35-.45.22-.53.08-.64v-26.02l.06-1.54.13-1.23.26-1.3.42-1.43.38-.92.56-1.04.83-1.16.6-.66.87-.77 1.19-.81 1.07-.54.96-.37 1.47-.42 1.18-.22 1.47-.16 1.56-.05 1.7.05 1.47.16 1.18.22 1.25.35 1.16.44 1.28.67.97.68.67.59.95 1.05.52.74.58 1.03.55 1.35.35 1.22.22 1.12.16 1.41.06 1.54v26.02l.02.36.06.28.22.53.35.45.45.35.53.22.28.06.36.02 7.15-.02.55-.15.26-.13.46-.35.18-.21.29-.5.09-.27.06-.28.02-.36v-28.04l-.1-2.37-.23-1.89-.42-2.05-.6-1.94-.77-1.82-.95-1.71-1.35-1.87-1.08-1.2-1.46-1.33-.29-.23-1.31-.93-2.06-1.14-1.88-.77-2.01-.6-1.87-.38-2.56-.29-2.21-.08-1.73.03-1.33.1-1.43.17-1.57.29-1.12.27-1.26.39-1.41.55-1.14.54-.89.5-1.21.78-.98.73-.74.64-1.03 1.01-.8.91-.91 1.19-.22.21-.52.33-.29.1-.3.07h-.72l-.56-.15-.49-.29-.41-.4-.29-.5-.09-.27-.07-.57v-3.45l-.08-.64-.22-.53-.16-.24-.41-.4-.24-.16-.25-.13-.28-.09-.28-.06-.36-.02h-7.28l-.36.02-.28.06-.28.09-.25.13-.24.16-.41.4-.16.24-.12.26-.1.27-.05.28-.03.36v6.87l.08.64.22.53.35.46.46.35.25.12.28.1.28.05 1.92.05zM256.31-38.42l.5.29.4.41.16.24.13.25.09.28.08.57v34.11l.02.36.06.28.22.53.34.45.22.19.5.29.55.15 6.98.02.36-.02.28-.06.53-.22.46-.35.34-.45.13-.26.15-.55.02-23.88.06-1.54.16-1.58.32-1.67.34-1.22.5-1.32.72-1.43.62-.96.83-1.06 1.15-1.14 1.07-.81 1.18-.69 1.28-.56 1.17-.37 1.71-.37 1.6-.18 1.59-.06 2.79-.02.55-.15.5-.29.22-.19.34-.45.13-.26.15-.55.02-5.57-.02-.36-.15-.55-.13-.26-.34-.45-.22-.19-.5-.29-.55-.15-2.3-.02-1.45.05-1.15.1-1.53.24-1.27.29-1.24.37-.98.36-1.36.62-.91.49-1.05.67-1.2.92-.9.84-.82.91-.59.76-.7 1.04-.74 1.3-.19.23-.45.36-.26.13-.56.16-.29.02-.57-.06-.28-.09-.26-.13-.24-.16-.42-.41-.29-.5-.15-.56-.02-.29-.02-5.25-.15-.55-.13-.26-.16-.24-.4-.4-.5-.29-.27-.09-.28-.06-.36-.02h-7.29l-.36.02-.55.15-.5.29-.22.19-.18.21-.29.5-.15.55-.02 7.23.02.36.06.28.09.28.13.25.34.46.46.35.26.12.27.1.28.05 1.92.05.29.05zM159.4-36.91l.13.57.28.52.41.42.24.17.54.23.29.06.37.02 7.19-.02.29-.06.54-.23.24-.17.22-.21.19-.22.16-.26.19-.43.85-1.42 1.08-1.18 1.14-.86.35-.21 1.22-.59.32-.13 1.49-.45 2.06-.35 2.51-.12 2.38.14 2.27.44.38.12 1.75.71 1.59 1.1 1.24 1.4.79 1.5.17.45.42 1.6.06.39.15 1.86-.03.56-.07.27-.23.5-.35.43-.45.33-.52.21-.55.07h-13.66l-2.12.06-2.12.18-1.98.3-2.12.5-1.44.47-1.59.67-1.45.8-1.32.91-1.18 1.03-.27.28-1 1.17-.84 1.27-.68 1.36-.52 1.45-.31 1.21-.28 1.99-.06 1.75.09 1.7.18 1.27.37 1.51.52 1.44.68 1.37 1.06 1.58.77.91 1.15 1.12 1.29 1.01 1.4.88 1.52.75.3.12 1.63.58 1.74.45 1.6.29 1.99.21 2.29.07 1.36-.03 1.47-.1 1.6-.21 1.37-.26 1.1-.28 1.25-.39 1.4-.56 1.12-.55.89-.51 1.2-.78.96-.74.89-.79.85-.84.64-.73 1.05-1.37.22-.2.51-.31.28-.1.3-.06.42-.02.28.02.56.15.5.29.4.4.29.5.15.56.02.28.02 3.81.15.55.29.5.18.21.46.35.53.22.28.06.36.02h7.2l.36-.02.56-.15.49-.29.41-.4.16-.24.22-.53.08-.64v-6.87l-.08-.64-.1-.28-.12-.25-.35-.46-.46-.35-.25-.12-.28-.1-.28-.05-1.59-.05-.28-.05-.53-.22-.46-.35-.19-.22-.28-.49-.1-.28-.05-.28-.02-18.4-.11-2.36-.28-2.16-.37-1.69-.73-2.2-.64-1.38-.95-1.59-1.13-1.47-.27-.29-1.05-1.04-1.48-1.18-1.97-1.2-1.81-.83-1.96-.68-1.86-.47-2.54-.43-2.43-.23-2.41-.07-2.53.07-2.24.21-2.12.33-1.76.4-1.88.58-1.77.7-1.92.98-1.54.99-1.16.9-1.29 1.2-1.35 1.58-.8 1.15-.87 1.54-.84 1.95-.26.92-.04.29zM168.99-17.73l.23-.49.58-.93.8-.79.42-.32 1.07-.6 1.4-.49.34-.09 1.82-.29 1.96-.1 13.38.02.56.15.27.13.46.37.19.22.28.52.13.57v.53l-.1.82-.16.81-.22.78-.28.77-.27.59-.39.73-.55.84-.42.56-.55.65-.6.61-.76.67-.59.46-.74.51-.78.47-.83.44-.86.39-1.02.39-.92.28-.94.23-.85.16-1 .13-1.14.09h-2l-1.15-.1-.96-.16-.91-.21-.65-.21-.77-.31-.91-.48-.65-.46-.4-.33-.51-.52-.59-.8-.22-.39-.29-.67-.21-.72-.16-1-.02-.85.15-1.45zM291.9-36.91l.13.57.28.52.41.42.24.17.54.23.29.06.37.02 7.19-.02.29-.06.54-.23.24-.17.22-.21.19-.22.16-.26.19-.43.85-1.42 1.08-1.18 1.14-.86.35-.21 1.22-.59.32-.13 1.49-.45 2.06-.35 2.51-.12 2.38.14 2.27.44.38.12 1.75.71 1.59 1.1 1.24 1.4.79 1.5.17.45.42 1.6.06.39.15 1.86-.03.56-.07.27-.23.5-.35.43-.45.33-.52.21-.55.07h-13.66l-2.12.06-2.12.18-1.98.3-2.12.5-1.44.47-1.59.67-1.45.8-1.32.91-1.18 1.03-.27.28-1 1.17-.84 1.27-.68 1.36-.52 1.45-.31 1.21-.28 1.99-.06 1.75.09 1.7.18 1.27.37 1.51.52 1.44.68 1.37 1.06 1.58.77.91 1.15 1.12 1.29 1.01 1.4.88 1.52.75.3.12 1.63.58 1.74.45 1.6.29 1.99.21 2.29.07 1.36-.03 1.47-.1 1.6-.21 1.37-.26 1.1-.28 1.25-.39 1.4-.56 1.12-.55.89-.51 1.2-.78.96-.74.89-.79.85-.84.64-.73 1.05-1.37.22-.2.51-.31.28-.1.3-.06.42-.02.28.02.56.15.5.29.4.4.29.5.15.56.02.28.02 3.81.15.55.29.5.18.21.46.35.53.22.28.06.36.02h7.2l.36-.02.56-.15.49-.29.41-.4.16-.24.22-.53.08-.64v-6.87l-.08-.64-.1-.28-.12-.25-.35-.46-.46-.35-.25-.12-.28-.1-.28-.05-1.59-.05-.28-.05-.53-.22-.46-.35-.19-.22-.28-.49-.1-.28-.05-.28-.02-18.4-.11-2.36-.28-2.16-.37-1.69-.73-2.2-.64-1.38-.95-1.59-1.13-1.47-.27-.29-1.05-1.04-1.48-1.18-1.97-1.2-1.81-.83-1.96-.68-1.86-.47-2.54-.43-2.43-.23-2.41-.07-2.53.07-2.24.21-2.12.33-1.76.4-1.88.58-1.77.7-1.92.98-1.54.99-1.16.9-1.29 1.2-1.35 1.58-.8 1.15-.87 1.54-.84 1.95-.26.92-.04.29zM301.49-17.73l.23-.49.58-.93.8-.79.42-.32 1.07-.6 1.4-.49.34-.09 1.82-.29 1.96-.1 13.38.02.56.15.27.13.46.37.19.22.28.52.13.57v.53l-.1.82-.16.81-.22.78-.28.77-.27.59-.39.73-.55.84-.42.56-.55.65-.6.61-.76.67-.59.46-.74.51-.78.47-.83.44-.86.39-1.02.39-.92.28-.94.23-.85.16-1 .13-1.14.09h-2l-1.15-.1-.96-.16-.91-.21-.65-.21-.77-.31-.91-.48-.65-.46-.4-.33-.51-.52-.59-.8-.22-.39-.29-.67-.21-.72-.16-1-.02-.85.15-1.45zM75.34-1.36l.29.5.18.21.22.19.5.29.55.15 7.15.02.36-.02.28-.06.27-.09.5-.29.4-.4.16-.24.13-.26.15-.55.02-45.82-.02-.36-.06-.28-.09-.27-.29-.5-.4-.4-.24-.16-.26-.13-.55-.15h-7.51l-.55.15-.26.13-.46.35-.34.45-.13.26-.15.55-.02 45.82.02.36z';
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

  // The close glyph is the X of the Toast close: 13px, a 2.4 stroke with round
  // caps, in currentColor.
  function makeCloseSvg() {
    var svg = mkSvg(13, 13, '0 0 24 24');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.4');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.appendChild(mkEl('path', { d: 'M18 6 6 18' }));
    svg.appendChild(mkEl('path', { d: 'm6 6 12 12' }));
    return svg;
  }

  // The wordmark replaces the text wordmark of the header. Its accessible name
  // stays the text it replaces.
  function makeWordmarkSvg() {
    var svg = mkSvg(55.5, 14, WORDMARK_VIEWBOX);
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
  // The name for a screen reader: the name of the fallback button, which the CMS
  // prints on the same page in the language of the site.
  var fallbackBtn = document.getElementById('cw-fallback-btn');
  circle.setAttribute('aria-label',
    (fallbackBtn && fallbackBtn.getAttribute('aria-label')) || 'Cinatra AI Assistant');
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
    left = Math.max(0, Math.min(window.innerWidth - 60, left));
    top = Math.max(0, Math.min(window.innerHeight - 60, top));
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

  // A dragged button stays on the screen when the browser window becomes smaller.
  window.addEventListener('resize', function() {
    if (!circle.style.left) return; // not dragged: the style sheet holds its place
    var pos = clampCirclePos(parseFloat(circle.style.left), parseFloat(circle.style.top));
    applyCirclePos(pos.left, pos.top);
  });

  // ---------------------------------------------------------------------------
  // DOM: expanded widget — panel (header + body)
  // ---------------------------------------------------------------------------
  var currentWidth = 580;
  var currentPanelHeight = 460;   // total panel height (header + body)
  var MIN_PANEL_HEIGHT = 460;
  var userResizedPanel = false;   // a manual drag pins the height (disables auto-grow)

  function maxPanelHeight() { return Math.max(MIN_PANEL_HEIGHT, window.innerHeight - 48); }

  function setWidgetSize() {
    cwWidget.style.width = currentWidth + 'px';
    cwWidget.style.height = currentPanelHeight + 'px';
  }

  // The style sheet is the base: 24px from the bottom and from the right. The
  // visual viewport is the part of the page that the person sees. The on-screen
  // keyboard, the address bar and a page wider than the phone make it smaller than
  // the window that `position: fixed` uses. The panel then moves and shrinks into
  // that part, so the header with the close control stays on the screen. A person
  // who zooms in (scale above 1) moves over the panel, so it stands still then.
  var visible = window.visualViewport;

  function placePanel(right, bottom, maxWidth, maxHeight) {
    cwWidget.style.right = right;
    cwWidget.style.bottom = bottom;
    cwWidget.style.maxWidth = maxWidth;
    cwWidget.style.maxHeight = maxHeight;
  }

  function fitPanel() {
    if (!visible || !isOpen || visible.scale > 1.01) return;
    // The place that the style sheet alone gives. The size stays as it is, so the
    // frame in the panel sees no resize for this measurement.
    cwWidget.style.right = cwWidget.style.bottom = '';
    var box = cwWidget.getBoundingClientRect();
    var hiddenRight = box.right + 24 - (visible.offsetLeft + visible.width);
    var hiddenBottom = box.bottom + 24 - (visible.offsetTop + visible.height);
    placePanel(
      hiddenRight > 0.5 ? 24 + hiddenRight + 'px' : '',
      hiddenBottom > 0.5 ? 24 + hiddenBottom + 'px' : '',
      'min(100vw - 48px, ' + (visible.width - 48) + 'px)',
      'min(100% - 48px, 100vh - 48px, ' + (visible.height - 48) + 'px)');
  }

  if (visible) {
    visible.addEventListener('resize', fitPanel);
    visible.addEventListener('scroll', fitPanel);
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
  closeBtn.appendChild(makeCloseSvg());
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
    // The chrome around the frame: the 53px header (12px padding twice, the
    // 28px close, its 1px bottom edge) and the 1px edge of the border-box
    // panel, top and bottom.
    var CHROME_H = 55;
    var clamped = Math.max(MIN_PANEL_HEIGHT, Math.min(height + CHROME_H, maxPanelHeight()));
    currentPanelHeight = clamped;
    setWidgetSize();
  }

  // §5 focus: advisory. Bring the panel forward / keep it open on a focus request.
  function handleFocus(focus) {
    if (typeof focus !== 'boolean') return;
    if (focus && !isOpen) {
      // The circle goes away: a focus on it moves to the control that takes its place.
      var circleHadFocus = shadow.activeElement === circle;
      openWidget();
      if (circleHadFocus) { closeBtn.focus(); }
    }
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
  //
  // The panel takes the place of the circle: the circle is not displayed while
  // the panel is open, so it is out of the tab order and of the accessibility tree.
  // ---------------------------------------------------------------------------
  function openWidget() {
    isOpen = true;
    circle.style.display = 'none';
    setWidgetSize();
    cwWidget.style.display = 'block';
    fitPanel();
    mountBridgeIframe();
  }

  function collapseWidget() {
    isOpen = false;
    cwWidget.style.display = 'none';
    placePanel('', '', '', '');
    circle.style.display = '';
  }

  // ---------------------------------------------------------------------------
  // Event wiring
  // ---------------------------------------------------------------------------
  // The control that the person used goes away, so the focus moves to the control
  // that takes its place. The script asks for the ring (focusVisible) only after a
  // click of a key (`detail` is 0 then). A click on the page
  // (below) also closes the panel; the focus then stays where the person clicked.
  // The click that ends a drag does not open the panel. A drag that ends beside the
  // button sends no such click, so a key never counts as the end of a drag.
  circle.addEventListener('click', function(e) {
    if (circleDragMoved && e.detail) { circleDragMoved = false; e.stopPropagation(); return; }
    openWidget();
    closeBtn.focus({ focusVisible: !e.detail });
  });
  closeBtn.addEventListener('click', function(e) {
    collapseWidget();
    circle.focus({ focusVisible: !e.detail });
  });

  // NOTE (cinatra#2674): there is deliberately NO second window 'message'
  // listener here. Protocol 1 kept one for the hosted sign-in popup, because the
  // popup posted the authorization code back to THIS page and this page redeemed
  // it. The frame now opens that popup itself and the return step posts to
  // `window.location.origin` — the frame's own origin — so a CMS page listening
  // for it receives nothing, whatever it claims. The only inbound listener this
  // shell installs is `onBridgeMessage`, bound to the frame.

  // A click on the page closes the panel. A press that starts on the panel and ends
  // on the page (a resize drag past the height limit) also sends a click to the page,
  // but it is not a click on the page: the panel stays open. The capture phase sees
  // each press, also one that the page or the resize corner stops.
  function isOnWidget(e) {
    var path = e.composedPath ? e.composedPath() : [];
    for (var p = 0; p < path.length; p++) { if (path[p] === rootEl) return true; }
    return false;
  }
  var pressedOnWidget = false;
  document.addEventListener('pointerdown', function(e) { pressedOnWidget = isOnWidget(e); }, true);

  document.addEventListener('click', function(e) {
    if (!isOpen || isOnWidget(e)) return;
    if (pressedOnWidget && e.detail) return; // `detail` is 0 when a key makes the click
    collapseWidget();
  });

  // ---------------------------------------------------------------------------
  // Resize: drag top-left corner to adjust width (left) and panel height (up). A
  // manual drag pins the height (disables the iframe-driven auto-grow). The drag
  // starts from the size on the screen, which can be smaller than the wanted size.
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
    var box = cwWidget.getBoundingClientRect();
    resizeStartWidth = box.width;
    resizeStartPanelH = box.height;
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
