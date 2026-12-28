#!/usr/bin/env node
// Negative controls for the widget source-of-truth parity gate (cinatra#411,
// cinatra#2674): each mutation removes exactly one protection from the
// canonical widget and the gate must go RED for it. An assertion that stays
// green under its own mutation is hollow — this is what keeps the gate itself
// honest as the widget evolves, the way a mutation-tested detector should.
//
// Two more lists follow the first one. STYLE_MUTATIONS change the fallback style
// sheet, which the same gate reads. BEHAVIOUR_MUTATIONS change what the canonical
// widget does (focus, drag, size, place), which the text of a file does not show:
// tests/test-widget-negotiation.mjs must go RED for each of them.
//
// Runs under plain `node tools/mutate-check.mjs` — no bundler, no npm install,
// no WordPress/Drupal. THIS FILE IS SHIPPED BYTE-IDENTICAL TO BOTH REPOS,
// alongside the gate it exercises: cinatra-ai/wordpress-plugin and
// cinatra-ai/drupal-module. It auto-detects the vendored widget the same way
// tools/widget-parity-check.mjs does (WP: assets/, Drupal: js/) because the
// widget's own content no longer tells the two copies apart — it is the UNION
// of both lanes' protections, read identically by whichever gate copy runs.
//
// Each mutation temporarily overwrites the repo's OWN vendored file and
// restores the original from memory in a `finally`, so an interrupted run
// cannot leave a mutated copy behind.
//
// Exit 0 = every mutation was caught (its check went red). Exit 1 = a mutation
// left its check green (HOLLOW) or matched nothing in the current file (INERT —
// the mutation has drifted from the source it targets; fix the mutation, not
// the check).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const SELF_PATH = fileURLToPath(import.meta.url);
const __dirname = path.dirname(SELF_PATH);
const REPO_ROOT = path.resolve(__dirname, "..");

// Same discriminator tools/widget-parity-check.mjs uses to locate the vendored
// widget — see that file for why the PATH, not the content, is the CMS tell.
const CANDIDATES = [
  ["assets/cinatra-widget.js", "WordPress"], // wordpress-plugin
  ["js/cinatra-widget.js", "Drupal"], // drupal-module
];
const found = CANDIDATES.find(([rel]) => fs.existsSync(path.join(REPO_ROOT, rel)));
if (!found) {
  console.error(
    `FAIL  no vendored widget found (looked for: ${CANDIDATES.map(([r]) => r).join(", ")})`,
  );
  process.exit(1);
}
const [widgetRel] = found;
const WIDGET = path.join(REPO_ROOT, widgetRel);
const STYLE = path.join(REPO_ROOT, widgetRel.startsWith("js/") ? "css" : "assets", "cinatra-fallback.css");
const GATE = path.join(__dirname, "widget-parity-check.mjs");
const BEHAVIOUR = path.join(REPO_ROOT, "tests", "test-widget-negotiation.mjs");

const HEADER_HOVER = "var(--cinatra-widget-hover-header, color-mix(in oklch, var(--cinatra-widget-header, Canvas), var(--cinatra-widget-foreground, CanvasText) 5%))";

const MUTATIONS = [
  ["0a  drop the Drupal broker read (the diagnostic string still names it)",
    (s) => s.replace("return window.drupalSettings && window.drupalSettings.cinatra;", "return null;")],
  ["0a  drop the WordPress broker read",
    (s) => s.replace("return window.CinatraConfig;", "return null;")],
  ["0a  make the Drupal broker unselectable",
    (s) => s.replace("    config = drupalConfig;", "    config = wordpressConfig;")],
  ["0a-2 select the broker by truthiness instead of by carrying a cinatraUrl",
    (s) => s.replace("  if (wordpressUrl) {\n    CMS = 'wordpress';", "  if (wordpressConfig) {\n    CMS = 'wordpress';")],
  ["0a-2 read the other host's global unguarded (a hostile getter aborts the mount)",
    (s) => s.replace("  function readBroker(read) {\n    try {\n      var value = read();\n      return value && typeof value === 'object' ? value : null;\n    } catch (_) {\n      return null;\n    }\n  }",
                     "  function readBroker(read) {\n    var value = read();\n    return value && typeof value === 'object' ? value : null;\n  }")],
  ["3f-2 remove the MAX_BRIDGE_EPOCHS ceiling (manufactured reloads become unbounded)",
    (s) => s.replace("      if (contextSent && bridgeEpochs >= MAX_BRIDGE_EPOCHS) return;\n", "")],
  ["3f-2 stop counting epochs (the ceiling can never be reached)",
    (s) => s.replace("    bridgeEpochs++;\n", "")],
  ["7c-2 put the inbound guard AFTER the shape check (a field is read first)",
    (s) => s.replace("    if (!inboundIsClean(d)) return;\n    if (!d || typeof d !== 'object' || typeof d.type !== 'string') return;\n    dispatchUplink(d);",
                     "    if (!d || typeof d !== 'object' || typeof d.type !== 'string') return;\n    if (!inboundIsClean(d)) return;\n    dispatchUplink(d);")],
  ["7d-2 stop re-bounding the required instance id at compose time",
    (s) => s.replace("    if (!instanceId) { return null; }\n", "")],
  ["7d-2 let sendToFrame post a null refusal",
    (s) => s.replace("    if (!message || typeof message !== 'object') { return false; }\n", "")],
  ["INV1 hide a banned token behind a regex literal (codex's counterexample to the old line heuristic)",
    (s) => s.replace("  var isOpen = false;",
                     "  var normalized = ''.replace(/\\//g, \"_\"), apiKey = 'secret';\n  var isOpen = false;")],
  ["7a-3 remove the credential walk's node budget (a wide structure spins it)",
    (s) => s.replace("    if (b.left <= 0) { return true; }\n    b.left--;\n", "")],
  ["7a-3 stop threading the budget through recursion (each branch gets a fresh one)",
    (s) => s.replace("containsCredentialShapedValue(value[i], d + 1, b)", "containsCredentialShapedValue(value[i], d + 1)")],
  ["7a-3 materialize every own key with Object.keys before the budget can stop it",
    (s) => s.replace(/    for \(var key in value\) \{\n(?:.*\n)*?      if \(b\.left <= 0\) \{ return true; \}\n      b\.left--;\n      if \(!Object\.prototype\.hasOwnProperty\.call\(value, key\)\) \{ continue; \}\n/,
                     "    var keys = Object.keys(value);\n    for (var ki = 0; ki < keys.length; ki++) {\n      var key = keys[ki];\n      if (b.left <= 0) { return true; }\n      b.left--;\n")],
  ["7a-3 spend the budget only AFTER the ownership test (an inherited-key loop runs free)",
    (s) => s.replace("      if (b.left <= 0) { return true; }\n      b.left--;\n      if (!Object.prototype.hasOwnProperty.call(value, key)) { continue; }",
                     "      if (!Object.prototype.hasOwnProperty.call(value, key)) { continue; }\n      if (b.left <= 0) { return true; }\n      b.left--;")],
  ["0a-2 probe the foreign broker's cinatraUrl outside the guard",
    (s) => s.replace("  function brokerUrl(broker) {\n    try {\n      var url = broker && broker.cinatraUrl;\n      return typeof url === 'string' && url ? url : '';\n    } catch (_) {\n      return '';\n    }\n  }",
                     "  function brokerUrl(broker) {\n    var url = broker && broker.cinatraUrl;\n    return typeof url === 'string' && url ? url : '';\n  }")],
  ["0a-3 read the other host's global eagerly",
    (s) => s.replace("  if (!wordpressUrl) {\n    drupalConfig = readBroker(function () { return window.drupalSettings && window.drupalSettings.cinatra; });\n    drupalUrl = brokerUrl(drupalConfig);\n  }",
                     "  drupalConfig = readBroker(function () { return window.drupalSettings && window.drupalSettings.cinatra; });\n  drupalUrl = brokerUrl(drupalConfig);")],
  ["0a-4 re-read the instance URL from the broker when building the src",
    (s) => s.replace("    var src = cinatraUrl + '/embed/assistant' +", "    var src = config.cinatraUrl + '/embed/assistant' +")],
  ["0b  hardcode the assistant handle",
    (s) => s.replace("var EMBED_ASSISTANT = CMS;", "var EMBED_ASSISTANT = 'wordpress';")],
  ["0d  put a hex colour back into the chrome",
    (s) => s.replace("background-color: var(--cinatra-widget-surface, Canvas);", "background-color: #f7f7f3;")],
  ["0d  put a named colour into the chrome",
    (s) => s.replace("background-color: var(--cinatra-widget-surface, Canvas);", "background-color: red;")],
  ["0d  put an upper-case colour function into the chrome",
    (s) => s.replace("background-color: var(--cinatra-widget-surface, Canvas);", "background-color: RGB(255 0 0);")],
  ["0d  use the shadow black outside a shadow",
    (s) => s.replace("background-color: var(--cinatra-widget-frame, Canvas);", "background-color: rgba(0,0,0,0.18);")],
  ["0d  give a box shadow a colour that is not black (the shadow black is the only literal that is not a theme value)",
    (s) => s.replace("0 4px 6px -4px rgba(0,0,0,0.1);',", "0 4px 6px -4px rgba(199,149,69,0.1);',")],
  ["0d  go back to the background shorthand for a colour slot",
    (s) => s.replace("background-color: var(--cinatra-widget-header, Canvas);", "background: var(--cinatra-widget-header, Canvas);")],
  ["0d  fall back to a colour that is not a system colour",
    (s) => s.replace(".cw-wordmark { display: block; color: var(--cinatra-widget-foreground, CanvasText); }", ".cw-wordmark { display: block; color: var(--cinatra-widget-foreground, black); }")],
  ["0d  set a colour from script",
    (s) => s.replace("  var isOpen = false;", "  circle.style.backgroundColor = 'red';\n  var isOpen = false;")],
  ["0d  paint the logo with a literal again",
    (s) => s.replace("var LOGO_COLOR = 'currentColor';", "var LOGO_COLOR = 'rgb(199, 149, 69)';")],
  ["0c  load the webfont from Google again",
    (s) => s.replace("  var isOpen = false;", "  var fontHref = 'https://fonts.googleapis.com/css2?family=Geist';\n  var isOpen = false;")],
  ["0c  drop Geist from the chrome font stack",
    (s) => s.replace("font-family: Geist, system-ui, sans-serif;", "font-family: system-ui, sans-serif;")],
  ["0e  drop the dark host page rule",
    (s) => s.replace("'@media (prefers-color-scheme: dark) {',", "'@media print {',")],
  ["0e  leave one role out of the dark rule",
    (s) => s.replace("    '    --cinatra-widget-logo: var(--cinatra-widget-dark-logo, #fafafa);',\n", "")],
  ["0e  put a colour that is not #rrggbb into the dark rule",
    (s) => s.replace("--cinatra-widget-logo: var(--cinatra-widget-dark-logo, #fafafa);", "--cinatra-widget-logo: var(--cinatra-widget-dark-logo, white);")],
  ["0e  ignore the dark value of the instance (a bare literal again)",
    (s) => s.replace("--cinatra-widget-surface: var(--cinatra-widget-dark-surface, #171717);", "--cinatra-widget-surface: #171717;")],
  ["0e  read the dark value of another role",
    (s) => s.replace("--cinatra-widget-surface: var(--cinatra-widget-dark-surface, #171717);", "--cinatra-widget-surface: var(--cinatra-widget-dark-frame, #171717);")],
  ["0f  leave the panel edges out of auto-grow (53px, not 55px: the frame is 2px short)",
    (s) => s.replace("var CHROME_H = 55;", "var CHROME_H = 53;")],
  ["0f  do not add the header and the edges to the reported height (the frame is 55px short)",
    (s) => s.replace("Math.min(height + CHROME_H, maxPanelHeight())", "Math.min(height, maxPanelHeight())")],
  ["0f  draw the wordmark in the cropped viewBox again (not the lockup)",
    (s) => s.replace("var WORDMARK_VIEWBOX = '-5.9 -79 357.6 90.2';", "var WORDMARK_VIEWBOX = '4 -69 338 70.66';")],
  ["0f  set the lockup gap by eye (4.6px, not 0.328 of 14px)",
    (s) => s.replace("gap: 4.59px;", "gap: 4.6px;")],
  ["0f  drop the launcher shadow (new: the launcher keeps it)",
    (s) => s.replace("    '  box-shadow: 0 4px 16px rgba(0,0,0,0.18);',\n", "")],
  ["0f  go back to the 32px launcher (new: 60px)",
    (s) => s.replace("'  width: 60px; height: 60px; border-radius: 9999px;',", "'  width: 32px; height: 32px; border-radius: 9999px;',")],
  ["0f  go back to the old launcher anchor (bottom 66px, right 36px)",
    (s) => s.replace("'  position: fixed; bottom: 24px; right: 24px;',", "'  position: fixed; bottom: 66px; right: 36px;',")],
  ["0f  draw the launcher mark at 14px again (new: 28px)",
    (s) => s.replace("'.cw-circle svg { width: 28px; height: 28px; }',", "'.cw-circle svg { width: 14px; height: 14px; }',")],
  ["0f  open the panel above the launcher again (bottom 96px; it takes the place of the launcher)",
    (s) => s.replace("    '.cw-widget {',\n    '  position: fixed; bottom: 24px; right: 24px;',", "    '.cw-widget {',\n    '  position: fixed; bottom: 96px; right: 24px;',")],
  ["0f  go back to the 1.5px launcher edge",
    (s) => s.replace("'  border: 1px solid var(--cinatra-widget-launcher-border, ButtonBorder); cursor: pointer;',", "'  border: 1.5px solid var(--cinatra-widget-launcher-border, ButtonBorder); cursor: pointer;',")],
  ["0f  go back to the 16px panel radius (the Popover has the 2xl radius)",
    (s) => s.replace("#f3f3f3); border-radius: 18px;',", "#f3f3f3); border-radius: 16px;',")],
  ["0f  give the header close the muted ink at rest (the ghost Button has the foreground)",
    (s) => s.replace("    '  color: var(--cinatra-widget-foreground, CanvasText);',\n    '  display: flex; align-items: center; justify-content: center; flex-shrink: 0;',", "    '  color: var(--cinatra-widget-muted-foreground, CanvasText);',\n    '  display: flex; align-items: center; justify-content: center; flex-shrink: 0;',")],
  ["0f  give the header close on hover the hover ink again (it goes with another ground)",
    (s) => s.replace("var(--cinatra-widget-foreground, CanvasText) 5%)); }',", "var(--cinatra-widget-foreground, CanvasText) 5%)); color: var(--cinatra-widget-hover-foreground, ButtonText); }',")],
  ["0f  leave the launcher mark on hover in the logo ink again (the hover ground goes with the hover ink)",
    (s) => s.replace("var(--cinatra-widget-hover, ButtonFace); color: var(--cinatra-widget-hover-foreground, ButtonText); }',", "var(--cinatra-widget-hover, ButtonFace); }',")],
  ["0f  drop the focus ring of the close control",
    (s) => s.replace("    '.cw-close:focus-visible { border-color: var(--cinatra-widget-ring, #44657f); outline: 3px solid var(--cinatra-widget-ring-halo-header, #c0cad2); outline-offset: 0; }',\n", "")],
  ["0f  put the launcher focus ring back on the border role (a 3px outline in the border colour)",
    (s) => s.replace("'.cw-circle:focus-visible { border-color: var(--cinatra-widget-ring, #44657f); outline: 3px solid var(--cinatra-widget-ring-halo, #c7d1d9); outline-offset: 0; }',", "'.cw-circle:focus-visible { outline: 3px solid var(--cinatra-widget-border, ButtonBorder); outline-offset: 0; }',")],
  ["0f  put the close focus ring back on the border role",
    (s) => s.replace("'.cw-close:focus-visible { border-color: var(--cinatra-widget-ring, #44657f); outline: 3px solid var(--cinatra-widget-ring-halo-header, #c0cad2); outline-offset: 0; }',", "'.cw-close:focus-visible { border-color: var(--cinatra-widget-border, ButtonBorder); outline: 3px solid var(--cinatra-widget-ring-halo-header, #c0cad2); outline-offset: 0; }',")],
  ["0f  drop the ring-colour border of the launcher focus (only the halo is left)",
    (s) => s.replace("'.cw-circle:focus-visible { border-color: var(--cinatra-widget-ring, #44657f); outline: 3px solid var(--cinatra-widget-ring-halo, #c7d1d9); outline-offset: 0; }',", "'.cw-circle:focus-visible { outline: 3px solid var(--cinatra-widget-ring-halo, #c7d1d9); outline-offset: 0; }',")],
  ["0f  draw the launcher halo in the full ring colour (the halo is the ring at 30%)",
    (s) => s.replace("'.cw-circle:focus-visible { border-color: var(--cinatra-widget-ring, #44657f); outline: 3px solid var(--cinatra-widget-ring-halo, #c7d1d9); outline-offset: 0; }',", "'.cw-circle:focus-visible { border-color: var(--cinatra-widget-ring, #44657f); outline: 3px solid var(--cinatra-widget-ring, #44657f); outline-offset: 0; }',")],
  ["0f  give the halo a system colour fallback (ButtonBorder does not read on its ground)",
    (s) => s.replace("'.cw-close:focus-visible { border-color: var(--cinatra-widget-ring, #44657f); outline: 3px solid var(--cinatra-widget-ring-halo-header, #c0cad2); outline-offset: 0; }',", "'.cw-close:focus-visible { border-color: var(--cinatra-widget-ring, #44657f); outline: 3px solid var(--cinatra-widget-ring-halo-header, ButtonBorder); outline-offset: 0; }',")],
  ["0d  give the ring a fallback that is not the stock neutral ring",
    (s) => s.replace("'.cw-close:focus-visible { border-color: var(--cinatra-widget-ring, #44657f); outline: 3px solid var(--cinatra-widget-ring-halo-header, #c0cad2); outline-offset: 0; }',", "'.cw-close:focus-visible { border-color: var(--cinatra-widget-ring, #000000); outline: 3px solid var(--cinatra-widget-ring-halo-header, #c0cad2); outline-offset: 0; }',")],
  ["0d  use the stock ring literal outside a focus border or outline",
    (s) => s.replace("background-color: var(--cinatra-widget-frame, Canvas);", "background-color: var(--cinatra-widget-ring, #44657f);")],
  ["0d  give the panel edge a fallback that is not the stock neutral edge",
    (s) => s.replace("var(--cinatra-widget-edge, #f3f3f3); border-radius: 18px;", "var(--cinatra-widget-edge, #e5e5e5); border-radius: 18px;")],
  ["0f  put the panel edge back on the border role (the Popover edge is the foreground at 5%)",
    (s) => s.replace("var(--cinatra-widget-edge, #f3f3f3); border-radius: 18px;", "var(--cinatra-widget-border, ButtonBorder); border-radius: 18px;")],
  ["0f  give the launcher the card ground again (the outline Button takes the background colour)",
    (s) => s.replace("'  background-color: var(--cinatra-widget-frame, ButtonFace);',", "'  background-color: var(--cinatra-widget-launcher, ButtonFace);',")],
  ["0f  take the transparent border off the header close (the ghost Button keeps a 1px edge)",
    (s) => s.replace("'  background: none; border: 1px solid transparent; box-sizing: border-box; cursor: pointer;',", "'  background: none; border: none; cursor: pointer;',")],
  ["0d  give the transparent keyword to a ground",
    (s) => s.replace("background-color: var(--cinatra-widget-header, Canvas);", "background-color: transparent;")],
  ["0f  draw the header close as a text glyph again",
    (s) => s.replace("  closeBtn.appendChild(makeCloseSvg());", "  closeBtn.textContent = '\u00d7';")],
  ["0f  draw the close X at another size",
    (s) => s.replace("var svg = mkSvg(13, 13, '0 0 24 24');", "var svg = mkSvg(16, 16, '0 0 24 24');")],
  ["0f  drop one stroke of the close X",
    (s) => s.replace("    svg.appendChild(mkEl('path', { d: 'm6 6 12 12' }));\n", "")],
  ["0f  draw the header close halo over the card (it sits on the header ground)",
    (s) => s.replace("'.cw-close:focus-visible { border-color: var(--cinatra-widget-ring, #44657f); outline: 3px solid var(--cinatra-widget-ring-halo-header, #c0cad2); outline-offset: 0; }',", "'.cw-close:focus-visible { border-color: var(--cinatra-widget-ring, #44657f); outline: 3px solid var(--cinatra-widget-ring-halo, #c7d1d9); outline-offset: 0; }',")],
  ["0d  give the header halo a fallback that is not its stock neutral value",
    (s) => s.replace("var(--cinatra-widget-ring-halo-header, #c0cad2)", "var(--cinatra-widget-ring-halo-header, #c7d1d9)")],
  ["0f  give the dark launcher edge the card composite again (#2e2e2e, not the outline Button #232323)",
    (s) => s.replace("--cinatra-widget-launcher-border: var(--cinatra-widget-dark-launcher-border, #232323);", "--cinatra-widget-launcher-border: var(--cinatra-widget-dark-launcher-border, #2e2e2e);")],
  ["0f  give the dark header halo a stock value that is not the stock neutral one",
    (s) => s.replace("--cinatra-widget-ring-halo-header: var(--cinatra-widget-dark-ring-halo-header, #464f58);", "--cinatra-widget-ring-halo-header: var(--cinatra-widget-dark-ring-halo-header, #3b454d);")],
  ["0e  leave the header halo out of the dark rule",
    (s) => s.replace("    '    --cinatra-widget-ring-halo-header: var(--cinatra-widget-dark-ring-halo-header, #464f58);',\n", "")],
  ["0f  hover the header close on the ghost ground again (it equals the header ground, or is 1.03:1 from it in retro light: no hover shows)",
    (s) => s.replace(HEADER_HOVER, "var(--cinatra-widget-hover, ButtonFace)")],
  ["0f  let the open panel run past the viewport (no width cap)",
    (s) => s.replace(" max-width: calc(100vw - 48px);", "")],
  ["0f  let the open panel run past the viewport (no height cap)",
    (s) => s.replace(" max-height: min(100% - 48px, 100vh - 48px);", "")],
  ["0f  let the open panel grow higher than a phone on a page that is wider than it (100% only)",
    (s) => s.replace("max-height: min(100% - 48px, 100vh - 48px);", "max-height: calc(100% - 48px);")],
  ["0d  give the header hover its literal grey as the fallback again (the ink comes from the theme)",
    (s) => s.replace(HEADER_HOVER, "var(--cinatra-widget-hover-header, #e7e7e7)")],
  ["0e  give the dark header hover its literal grey as the fallback again",
    (s) => s.replace("--cinatra-widget-hover-header: var(--cinatra-widget-dark-hover-header);", "--cinatra-widget-hover-header: var(--cinatra-widget-dark-hover-header, #2f2f2f);")],
  ["0e  leave the header hover out of the dark rule",
    (s) => s.replace("    '    --cinatra-widget-hover-header: var(--cinatra-widget-dark-hover-header);',\n", "")],
  ["0e  leave the ring halo out of the dark rule",
    (s) => s.replace("    '    --cinatra-widget-ring-halo: var(--cinatra-widget-dark-ring-halo, #323c44);',\n", "")],
  ["0f  give the dark launcher halo the card composite again (#3b454d, not the page composite #323c44)",
    (s) => s.replace("--cinatra-widget-ring-halo: var(--cinatra-widget-dark-ring-halo, #323c44);", "--cinatra-widget-ring-halo: var(--cinatra-widget-dark-ring-halo, #3b454d);")],
  ["0f  give the dark edge a stock value that is not the stock neutral dark edge",
    (s) => s.replace("--cinatra-widget-edge: var(--cinatra-widget-dark-edge, #222222);", "--cinatra-widget-edge: var(--cinatra-widget-dark-edge, #2e2e2e);")],
  ["0e  set the launcher role in the dark rule again (no part reads it)",
    (s) => s.replace("    '    --cinatra-widget-logo: var(--cinatra-widget-dark-logo, #fafafa);',\n", "    '    --cinatra-widget-logo: var(--cinatra-widget-dark-logo, #fafafa);',\n    '    --cinatra-widget-launcher: var(--cinatra-widget-dark-launcher, #171717);',\n")],
  ["0e  leave the ring out of the dark rule",
    (s) => s.replace("    '    --cinatra-widget-ring: var(--cinatra-widget-dark-ring, #8fb0cc);',\n", "")],
  ["0f  give the dark ring a stock value that is not the stock neutral dark ring",
    (s) => s.replace("--cinatra-widget-ring: var(--cinatra-widget-dark-ring, #8fb0cc);", "--cinatra-widget-ring: var(--cinatra-widget-dark-ring, #2e2e2e);")],
  ["0e  read the dark border for the ring in dark",
    (s) => s.replace("--cinatra-widget-ring: var(--cinatra-widget-dark-ring, #8fb0cc);", "--cinatra-widget-ring: var(--cinatra-widget-dark-border, #8fb0cc);")],
  ["0f  shrink the close control below the icon-sm size",
    (s) => s.replace("'  width: 28px; height: 28px; padding: 0; border-radius: 18px;',", "'  width: 24px; height: 24px; padding: 0; border-radius: 18px;',")],
  ["3a  drop allow-popups from the sandbox",
    (s) => s.replace("'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox'",
                     "'allow-scripts allow-same-origin allow-popups-to-escape-sandbox'")],
  ["3a  widen the sandbox by one flag",
    (s) => s.replace("'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox'",
                     "'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms'")],
  ["3f-2 remove the same-nonce replay guard",
    (s) => s.replace("      if (contextSent && d.nonce === frameNonce) return;\n", "")],
  ["3f-2 remove the epoch reset",
    (s) => s.replace("      if (contextSent) { resetBridgeEpoch(); }\n", "")],
  ["3f-2 move the epoch reset BEFORE the transport checks (DoS on a malformed READY)",
    (s) => s.replace("      var ports = event.ports;", "      if (contextSent) { resetBridgeEpoch(); }\n      var ports = event.ports;")
             .replace("      if (!transferredPort && requirePort) return;\n      if (contextSent) { resetBridgeEpoch(); }\n",
                      "      if (!transferredPort && requirePort) return;\n")],
  ["3f-2 remove the requirePort fail-closed check (the ordering anchor)",
    (s) => s.replace("      if (!transferredPort && requirePort) return;\n", "")],
  ["3f-2 let the epoch reset leak the retired port",
    (s) => s.replace("      try { activePort.close(); } catch (_) {}\n", "")],
  ["3f-2 spend the seq gate before the closed type set",
    (s) => s.replace("    if (!isKnownUplinkType(d.type)) return false;\n    if (typeof d.correlationId !== 'string' || d.correlationId !== correlationId) return false;\n    if (!acceptInboundSeq(d.seq)) return false;",
                     "    if (typeof d.correlationId !== 'string' || d.correlationId !== correlationId) return false;\n    if (!acceptInboundSeq(d.seq)) return false;\n    if (!isKnownUplinkType(d.type)) return false;")],
  ["3f-2 drop the no-retry-storm latch ordering",
    (s) => s.replace("      contextSent = true;\n      if (!sendToFrame(buildEmbedContext(d.nonce))) {",
                     "      if (!sendToFrame(buildEmbedContext(d.nonce))) {\n        contextSent = true;")],
  ["3f-4 silently reduce a multi-port READY to its first port",
    (s) => s.replace("      if (ports && ports.length > 1) return;\n", "")],
  ["7a-2 make the credential guard fail OPEN at its depth bound",
    (s) => s.replace("    if (d >= 8) { return true; }", "    if (d >= 8) { return false; }")],
  ["7a-2 make the credential guard fail OPEN on a non-plain container",
    (s) => s.replace("    if (tag !== '[object Object]') { return true; }", "    if (tag !== '[object Object]') { return false; }")],
  ["7b  bypass the outbound choke point (sendToFrame stops consulting the guard)",
    (s) => s.replace(/    if \(containsCredentialShapedValue\(message\)\) \{[\s\S]*?\n    \}\n(?=    if \(activeTransport === 'port')/, "")],
  ["7c  drop the inbound guard on the port transport",
    (s) => s.replace(/(function onPortMessage\(event\) \{[\s\S]*?)    if \(!inboundIsClean\(d\)\) return;\n/, "$1")],
  ["7d  drop the selector normalization",
    (s) => s.replace("  function asSelector(value) {", "  function asSelectorRenamed(value) {")],
  ["7e  scan only the ENCODED url (the encoding bypass)",
    (s) => s.replace("if (containsCredentialShapedValue(rawParts) || containsCredentialShapedValue(src)) {",
                     "if (containsCredentialShapedValue(src)) {")],
  ["7f  drop the same-origin refusal",
    (s) => s.replace("  if (pageOrigin && cinatraOrigin === pageOrigin) {", "  if (false) {")],
  // 7g — the storage channel (cinatra#2683). The ban became a channel, so each
  // wall of that channel gets its own negative control: a second storage touch,
  // a write that skips the shape bound, a write that skips the credential guard,
  // a read that returns whatever was stored, a key that stops naming the user,
  // and the correlationId being persisted instead of minted per document.
  ["7g  touch localStorage a second time, outside the one accessor",
    (s) => s.replace("  function readStoredThreadId(key) {\n    var store = threadStore();",
                     "  function readStoredThreadId(key) {\n    var store = window.localStorage;")],
  ["7g  persist a value without bounding its SHAPE",
    (s) => s.replace("    if (typeof id !== 'string' || !ID_PATTERN.test(id)) return;\n", "")],
  ["7g  persist without the credential guard (storage is where a credential would REST)",
    (s) => s.replace("    if (containsCredentialShapedValue(id)) return;\n", "")],
  ["7g  return whatever was stored, unbounded, into the frame's strict schema",
    (s) => s.replace("    if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) return null;",
                     "    if (typeof entry.id !== 'string') return null;")],
  ["7g  key the remembered thread by the site alone (one browser profile, two people)",
    (s) => s.replace("    var user = cmsUserKey();\n    if (!user) return null;\n", "    var user = 'any';\n")],
  ["7g  persist the bridge correlationId itself (a nonce that outlives its document)",
    (s) => s.replace("    correlationId = mintCorrelationId();", "    correlationId = resolveThreadId();")],
  ["7g  reach for sessionStorage",
    (s) => s.replace("      var s = window.localStorage;", "      var s = window.sessionStorage;")],
  ["7g  drop the INSTANCE ORIGIN from the key (two deployments share one bucket)",
    (s) => s.replace("    return THREAD_STORE_PREFIX + '|' + cinatraOrigin + '|' + instanceId +",
                     "    return THREAD_STORE_PREFIX + '|' + instanceId +")],
  ["7g  drop the ASSISTANT from the key (the two CMS personas share one bucket)",
    (s) => s.replace("      '|' + EMBED_ASSISTANT + '|' + user;", "      '|' + user;")],
  ["7g  treat anonymous (uid 0) as a person",
    (s) => s.replace("    if (!key || key === '0') return '';", "    if (!key) return '';")],
  ["7g  add a SECOND storage write outside the guarded one",
    (s) => s.replace("  function resolveThreadId() {",
                     "  function rememberSomethingElse(k, v) { var st = threadStore(); if (st) { try { st.setItem(k, v); } catch (_) {} } }\n  function resolveThreadId() {")],
  ["7g  stop bounding the entry's age (an unusable thread never ages out)",
    (s) => s.replace("    if (age < 0 || age > THREAD_STORE_MAX_AGE_MS) return null;\n", "")],
  ["7g  refresh the entry on every USE (the expiry resets and never arrives)",
    (s) => s.replace("    if (stored) return stored.id;",
                     "    if (stored) { writeStoredThreadId(key, stored.id); return stored.id; }")],
];

// The dark rule comes last in the style sheet: its closing brace ends the file.
const inDarkRule = (s, rule) => s.replace(/\}\s*$/, `${rule}\n}\n`);
const STYLE_MUTATIONS = [
  ["0f  give the notice close a hover rule (the Toast close has none)",
    (s) => s.replace("@media (prefers-color-scheme: dark) {", "#cw-fallback-error .cw-fe-close:hover { opacity: 1; }\n@media (prefers-color-scheme: dark) {")],
  ["0f  give the notice close a hover rule in the dark rule only",
    (s) => inDarkRule(s, "#cw-fallback-error .cw-fe-close:hover { opacity: 1; }")],
  ["0f  give the notice close a hover rule in the dark rule, behind another selector",
    (s) => inDarkRule(s, "#cw-fallback-error .cw-fe-close:active, #cw-fallback-error .cw-fe-close:hover { opacity: 1; }")],
  ["0f  leave the mark of the fallback button on hover in the logo ink again",
    (s) => s.replace(/(#cw-fallback-btn:hover \{\s*background-color: [^;]*;)\s*color: [^;]*;/, "$1")],
  ["0f  restyle the notice message in the dark rule only",
    (s) => inDarkRule(s, "#cw-fallback-error .cw-fe-msg { font-size: 16px; }")],
];

const BEHAVIOUR_MUTATIONS = [
  ["swap   leave the round button on the screen while the panel is open",
    (s) => s.replace("    circle.style.display = 'none';\n", "")],
  ["swap   do not bring the round button back",
    (s) => s.replace("    circle.style.display = '';\n", "")],
  ["swap   focus the close control before the panel shows (a hidden parent: no focus)",
    (s) => s.replace("    openWidget();\n    closeBtn.focus({ focusVisible: !e.detail });", "    closeBtn.focus({ focusVisible: !e.detail });\n    openWidget();")],
  ["swap   the same, when the frame opens the panel",
    (s) => s.replace("      openWidget();\n      if (circleHadFocus) { closeBtn.focus(); }", "      if (circleHadFocus) { closeBtn.focus(); }\n      openWidget();")],
  ["swap   focus the round button before it shows",
    (s) => s.replace("    collapseWidget();\n    circle.focus({ focusVisible: !e.detail });", "    circle.focus({ focusVisible: !e.detail });\n    collapseWidget();")],
  ["theme  put a ground and a sign of two sources together again (the panel close on hover)",
    (s) => s.replace(HEADER_HOVER + "; }", "var(--cinatra-widget-hover-header, #e7e7e7); color: var(--cinatra-widget-hover-foreground, ButtonText); }")],
  ["swap   hand no focusVisible to the close control when the panel opens",
    (s) => s.replace("closeBtn.focus({ focusVisible: !e.detail });", "closeBtn.focus();")],
  ["grow   do not add the header and the edges to the reported height",
    (s) => s.replace("Math.min(height + CHROME_H, maxPanelHeight())", "Math.min(height, maxPanelHeight())")],
  ["size   start a resize drag from the wanted width, not from the drawn width",
    (s) => s.replace("resizeStartWidth = box.width;", "resizeStartWidth = currentWidth;")],
  ["size   start a resize drag from the wanted height, not from the drawn height",
    (s) => s.replace("resizeStartPanelH = box.height;", "resizeStartPanelH = currentPanelHeight;")],
  ["screen ignore a new size of the visual viewport",
    (s) => s.replace("    visible.addEventListener('resize', fitPanel);\n", "")],
  ["screen ignore a move of the visual viewport",
    (s) => s.replace("    visible.addEventListener('scroll', fitPanel);\n", "")],
  ["screen do not fit the panel when it opens",
    (s) => s.replace("    fitPanel();\n    mountBridgeIframe();", "    mountBridgeIframe();")],
  ["screen read the height of the visual viewport without its offset",
    (s) => s.replace("(visible.offsetTop + visible.height)", "visible.height")],
  ["screen read the width of the visual viewport without its offset",
    (s) => s.replace("(visible.offsetLeft + visible.width)", "visible.width")],
  ["screen set no height limit for the visual viewport",
    (s) => s.replace("'min(100% - 48px, 100vh - 48px, ' + (visible.height - 48) + 'px)'", "''")],
  ["screen measure from the last place, not from the place of the style sheet",
    (s) => s.replace("    cwWidget.style.right = cwWidget.style.bottom = '';\n", "")],
  ["screen move the panel while the person zooms in",
    (s) => s.replace(" || visible.scale > 1.01", "")],
  ["screen keep the last place when the panel closes",
    (s) => s.replace("    placePanel('', '', '', '');\n    circle.style.display", "    circle.style.display")],
  ["drag   open the panel with the click that ends a drag of the round button",
    (s) => s.replace("    if (circleDragMoved && e.detail) { circleDragMoved = false; e.stopPropagation(); return; }\n", "")],
  ["drag   take the next Enter for the end of a drag",
    (s) => s.replace("if (circleDragMoved && e.detail) {", "if (circleDragMoved) {")],
  ["drag   close the panel with the click that ends a resize drag beside it",
    (s) => s.replace("    if (pressedOnWidget && e.detail) return;", "")],
  ["drag   take a click that a key makes on the page for the end of a drag",
    (s) => s.replace("if (pressedOnWidget && e.detail) return;", "if (pressedOnWidget) return;")],
  ["drag   listen for a press outside the capture phase",
    (s) => s.replace("pressedOnWidget = isOnWidget(e); }, true);", "pressedOnWidget = isOnWidget(e); });")],
];

let hollow = 0;
let total = 0;
for (const [file, check, mutations] of [
  [WIDGET, GATE, MUTATIONS],
  [STYLE, GATE, STYLE_MUTATIONS],
  [WIDGET, BEHAVIOUR, BEHAVIOUR_MUTATIONS],
]) {
  const original = fs.readFileSync(file, "utf8");
  try {
    for (const [label, mutate] of mutations) {
      total++;
      const mutated = mutate(original);
      if (mutated === original) {
        console.log(`  INERT   ${label}  (the mutation matched nothing — fix the mutation, not the check)`);
        hollow++;
        continue;
      }
      fs.writeFileSync(file, mutated);
      let red = false;
      try {
        execFileSync("node", [check], { cwd: REPO_ROOT, stdio: "pipe" });
      } catch (_) {
        red = true;
      }
      console.log(`  ${red ? "CAUGHT " : "HOLLOW "} ${label}`);
      if (!red) hollow++;
    }
  } finally {
    fs.writeFileSync(file, original);
  }
}
console.log(hollow === 0
  ? `\nALL ${total} MUTATIONS CAUGHT`
  : `\n${hollow} MUTATION(S) NOT CAUGHT`);
process.exit(hollow === 0 ? 0 : 1);
