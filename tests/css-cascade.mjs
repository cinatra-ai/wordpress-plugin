// The value that a style sheet gives to an element of the test stand-in, worked out as a
// browser does it: every rule that matches counts, `!important` wins, then the style of the
// element itself, then the weight of the selector, then the last declaration. A property that
// inherits goes up through the parents and out of a shadow root to its host, a shorthand sets
// its longhands, and var() reads the custom properties of the element.
//
// It knows what the two style sheets of the widget use. Anything else in them is an ERROR, so
// that no rule is left out in silence.

const INHERITS = /^(--.*|color|fill|stroke|visibility|pointer-events)$/;
const INITIAL = {
  "display": "inline", "visibility": "visible", "opacity": "1", "pointer-events": "auto", "background-color": "transparent",
  "color": "CanvasText", "fill": "black", "stroke": "none", "clip": "auto", "position": "static", "overflow": "visible",
  "width": "auto", "height": "auto", "max-width": "none", "max-height": "none",
  "transition-property": "all", "transition-duration": "0s", "transition-delay": "0s", "animation-name": "none",
};
// A browser drops a declaration with a value that it does not know. Here such a value is an error.
const VALUES = {
  "display": /^(none|(inline-)?(block|flex|grid)|inline)$/,
  "visibility": /^(visible|hidden|collapse)$/,
  "opacity": /^\d*\.?\d+%?$/,
  "transition-duration": /^\d*\.?\d+m?s(, \d*\.?\d+m?s)*$/,
  "transition-delay": /^-?\d*\.?\d+m?s(, -?\d*\.?\d+m?s)*$/,
};
const cannotRead = (text) => { throw new Error(`css-cascade: cannot read "${String(text).trim()}"`); };

// Splits at a separator that is not inside brackets.
const split = (text, separator) => {
  const all = [""];
  let depth = 0;
  for (const c of text) {
    depth += c === "(" ? 1 : c === ")" ? -1 : 0;
    if (c === separator && !depth) all.push("");
    else all[all.length - 1] += c;
  }
  return all.map((s) => s.trim()).filter(Boolean);
};

const SHORTHANDS = {
  "background": (value) => ({ "background-color": value === "none" ? "transparent" : value }),
  "transition": (value) => {
    const parts = split(value, ",").map((part) => {
      const words = split(part, " ");
      const times = words.filter((w) => /^-?[\d.]+m?s$/.test(w));
      const names = words.filter((w) => !times.includes(w) && !/^(ease[a-z-]*|linear|step-\w+|normal|allow-discrete|(steps|linear|cubic-bezier)\(.*\))$/.test(w));
      if (names.length > 1 || /\(/.test(names)) cannotRead(value);
      return [names[0] || "all", times[0] || "0s", times[1] || "0s"];
    });
    return Object.fromEntries(["property", "duration", "delay"].map((what, i) => [`transition-${what}`, parts.map((p) => p[i]).join(", ")]));
  },
  // Each word can be the name. Only a name that has keyframes counts.
  "animation": (value) => ({ "animation-name": value }),
};
const declarationsOf = (body) => split(body, ";").flatMap((text) => {
  const [, name, value, important] = text.match(/^(--[\w-]+|[a-z-]+)\s*:\s*([\s\S]*?)\s*(!\s*important)?$/) || cannotRead(text);
  return Object.entries(SHORTHANDS[name] ? SHORTHANDS[name](value) : { [name]: value })
    .map(([longhand, its]) => ({ name: longhand, value: its, important: !!important }));
});

const PSEUDO = {
  ":host": (el, state, shadow) => !!shadow && el === shadow.host,
  ":hover": (el, state) => within(state.hover, el),
  ":focus": (el, state) => el === state.focus,
  ":focus-visible": (el, state) => el === state.focus && !!state.ring,
};
// ".a .b:hover" as [[".b", ":hover"], [".a"]], from right to left; a ">" stays as [">"].
const compoundsOf = (selector) => selector.replace(/>/g, " > ").trim().split(/\s+/).reverse().map((compound) => {
  const parts = compound.match(/^>$|\*|[.#:]?[\w-]+/g) || [];
  return parts.join("") === compound && parts.every((p) => p[0] !== ":" || PSEUDO[p]) ? parts : cannotRead(selector);
});
const weightOf = (compounds) => compounds.flat()
  .reduce((sum, p) => sum + (p[0] === "#" ? 1e6 : /[.:]/.test(p[0]) ? 1e3 : /[*>]/.test(p) ? 0 : 1), 0);

const sheets = new Map();
/** The rules of a style sheet, in order. `dark` is true or false in a block for one mode, else undefined. */
export function readSheet(css) {
  if (sheets.has(css)) return sheets.get(css);
  const sheet = { rules: [], keyframes: {} };
  const read = (text, dark) => {
    for (let rest = text.trim(); rest;) {
      const open = rest.indexOf("{");
      let end = open + 1;
      for (let depth = 1; depth; end++) {
        if (open < 0 || end >= rest.length) cannotRead(rest);
        depth += rest[end] === "{" ? 1 : rest[end] === "}" ? -1 : 0;
      }
      const [head, body] = [rest.slice(0, open).trim(), rest.slice(open + 1, end - 1)];
      rest = rest.slice(end).trim();
      const [, scheme] = head.match(/^@media \(prefers-color-scheme: (dark|light)\)$/) || [];
      const [, frames] = head.match(/^@keyframes ([\w-]+)$/) || [];
      if (scheme && dark === undefined) read(body, scheme === "dark");
      else if (frames) sheet.keyframes[frames] = body;
      else if (/[@;}]/.test(head) || body.includes("{")) { if (head !== "@font-face") cannotRead(head); }
      else {
        const declarations = declarationsOf(body);
        for (const selector of split(head, ",")) {
          const compounds = compoundsOf(selector);
          sheet.rules.push({ selector, compounds, weight: weightOf(compounds), declarations, dark });
        }
      }
    }
  };
  read(css.replace(/\/\*[\s\S]*?\*\//g, ""));
  sheets.set(css, sheet);
  return sheet;
}

const parentOf = (el) => el.parentNode || el.host || null;
const within = (el, outer) => !!el && (el === outer || within(parentOf(el), outer));
const treeOf = (el) => (el.parentNode ? treeOf(el.parentNode) : el);

/**
 * `sources()` gives the style sheets as they are now, a list of { css, shadow }; one of the page
 * has no `shadow`. `state` is read at each call too: { dark, hover, focus, ring }, which is the mode,
 * the element under the mouse, the element with the focus, and whether this focus shows its ring.
 */
export function cascade(sources, state) {
  const fits = (el, parts, shadow) => parts.every((part) =>
    part[0] === ":" ? PSEUDO[part](el, state, shadow)
      : part[0] === "." ? (el._className || el.attributes.class || "").split(" ").includes(part.slice(1))
        : part[0] === "#" ? (el.id || el.attributes.id) === part.slice(1)
          : part === "*" || el._tag === part);
  const matches = (el, [parts, ...before], shadow) => {
    if (!fits(el, parts, shadow)) return false;
    if (!before.length) return true;
    const direct = before[0][0] === ">";
    for (let up = parentOf(el); up; up = direct ? null : parentOf(up)) {
      if (matches(up, direct ? before.slice(1) : before, shadow)) return true;
    }
    return false;
  };
  // A sheet in a shadow root is for the elements in it, and with :host for its host.
  const reaches = (el, { compounds }, shadow) => (shadow
    ? treeOf(el) === shadow || (el === shadow.host && compounds[0].includes(":host")) : !treeOf(el).host);

  // The declaration that wins. First the layer: 0 the browser and the attributes, 1 a sheet in a
  // shadow root, 2 a sheet of the page, 3 the element itself, 4 and 5 the important ones of 2 and 1.
  const winner = (el, property) => {
    let [value, topLayer, topWeight] = [undefined, 0, 0];
    const offer = (declaration, layer, weight = 0) => {
      if (declaration.name !== property && (declaration.name !== "all" || property.startsWith("--"))) return;
      if (layer > topLayer || (layer === topLayer && weight >= topWeight)) [value, topLayer, topWeight] = [declaration.value, layer, weight];
    };
    if (el.hidden || el.attributes.hidden !== undefined) offer({ name: "display", value: "none" }, 0);
    if (["svg", "path"].includes(el._tag)) for (const name of ["fill", "stroke"]) if (el.attributes[name]) offer({ name, value: el.attributes[name] }, 0);
    for (const { css, shadow } of sources()) {
      for (const rule of readSheet(css).rules) {
        if (rule.dark !== undefined && rule.dark !== !!state.dark) continue;
        if (!reaches(el, rule, shadow) || !matches(el, rule.compounds, shadow)) continue;
        for (const d of rule.declarations) offer(d, d.important ? (shadow ? 5 : 4) : (shadow ? 1 : 2), rule.weight);
      }
    }
    if (el.attributes.style !== undefined || el.style.cssText !== undefined) cannotRead("a style set as text");
    for (const [name, own] of Object.entries(el.style)) {
      if (own) declarationsOf(`${name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}: ${own}`).forEach((d) => offer(d, 3));
    }
    return value;
  };

  // The value with each var() filled in; undefined when one of them has no value.
  const filled = (el, value) => {
    const start = value.indexOf("var(");
    if (start < 0) return value;
    let end = start + 4;
    for (let depth = 1; depth; end++) depth += value[end] === "(" ? 1 : value[end] === ")" ? -1 : 0;
    const [, name, instead] = value.slice(start + 4, end - 1).match(/^\s*(--[\w-]+)\s*(?:,([\s\S]*))?$/) || cannotRead(value);
    const its = look(el, name) ?? (instead === undefined ? undefined : filled(el, instead.trim()));
    const rest = filled(el, value.slice(end));
    return its === undefined || rest === undefined ? undefined : value.slice(0, start) + its + rest;
  };

  /** The computed value of `property` on `el`; undefined for a custom property that has none. */
  const look = (el, property) => {
    if (!property.startsWith("--") && !(property in INITIAL)) cannotRead(property);
    const declared = winner(el, property);
    let value = declared === undefined ? undefined : filled(el, declared);
    if (/^revert/.test(value)) cannotRead(value);
    if (value === undefined || value === "unset") value = INHERITS.test(property) ? "inherit" : "initial";
    if (/^currentcolor$/i.test(value)) { if (property !== "color") return look(el, "color"); value = "inherit"; }
    if (value === "inherit") return parentOf(el) ? look(parentOf(el), property) : INITIAL[property];
    if (value === "initial") return INITIAL[property];
    return VALUES[property] && !VALUES[property].test(value) ? cannotRead(`${property}: ${value}`) : value;
  };

  /** Whether a change of one of these properties of `el` takes time, by a transition or an animation. */
  const fades = (el, properties) => {
    const covers = (name) => name === "all" || name.startsWith("--") || properties.some((p) => p === name || p.startsWith(`${name}-`));
    const [names, durations, delays] = ["property", "duration", "delay"].map((what) => look(el, `transition-${what}`).split(/,\s*/));
    const animations = look(el, "animation-name").split(/[\s,]+/);
    return names.some((name, i) => covers(name) && parseFloat(durations[i % durations.length]) + parseFloat(delays[i % delays.length]) > 0) ||
      sources().some(({ css }) => animations.some((name) => [...(readSheet(css).keyframes[name] || "").matchAll(/([\w-]+)\s*:/g)].some(([, set]) => covers(set))));
  };

  return { look, fades };
}
