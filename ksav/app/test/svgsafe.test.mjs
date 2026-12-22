// The SVG allow-list, and the three ways it can be wrong.
//
// # The finding
//
// Issue #53: every page of every preview reached the document through
// `host.innerHTML = svg` — three sites, no sanitizer, no allow-list — and
// `flattenGlyphs` made it sharper by rewriting `<use>` into `<path>` with
// **string surgery**, keeping every attribute the `<use>` carried. A string
// assigned to `innerHTML` is parsed as markup in the serve origin, so every
// attribute on it was a decision the application had to get right and had not.
//
// `svgsafe.ts` is the answer: a pure filter over the string, called at the three
// sites before anything reaches `innerHTML`.
//
// # What is pinned here, and why each of the three is a different failure
//
//   1. **A payload does not survive.** The obvious assertion, and the one that
//      does nothing on its own: a sanitizer that dropped *everything* passes it.
//   2. **A page survives intact.** The assertion that gives (1) its meaning, and
//      the one that is not hypothetical — the measured vocabulary contains `a`,
//      because Typst emits an `<a>` with a transparent `<rect>` and no `href` for
//      a link's hit area. An allow-list written by reading an SVG file drops
//      `<a>`, and then every link in every document disappears with nothing in
//      the suite able to see it. So the fixture below is built from the measured
//      vocabulary and the assertion is **identity**: the filter changes nothing
//      at all.
//   3. **The two lists cannot disagree silently.** `engine/tests/svg_output.rs`
//      owns the measurement and asserts the engine never emits a refused name; the
//      half that can be checked here is that this side's copies of the measured
//      lists are the generated ones, so a widened vocabulary cannot be reached
//      round the generator.
//
// Mutation lives in the input strings, which are the whole attack surface here
// and need no DOM — `test/harness.mjs` installs none on purpose, and a sanitizer
// whose fence needs a browser is a fence that gets skipped.

import { check, ok, notOk } from "./harness.mjs";
import {
  DENIED_SVG_ELEMENTS,
  SAFE_SVG_ATTRIBUTES,
  SAFE_SVG_ELEMENTS,
  sanitizeSvg,
} from "../.tmp-test/svgsafe.mjs";
import { SVG_ATTRIBUTES, SVG_ELEMENTS } from "../.tmp-test/svg-vocabulary.gen.mjs";

/** A page built from the measured vocabulary, so (2) is an identity claim. */
function measuredPage() {
  const attrs = SVG_ATTRIBUTES.map((a) => ` ${a}="1"`).join("");
  const body = SVG_ELEMENTS.filter((e) => e !== "svg")
    .map((e) => (e === "a" || e === "use" || e === "image" ? `<${e}><rect width="1" height="1"/></${e}>` : `<${e} width="1" height="1"/>`))
    .join("");
  return `<svg viewBox="0 0 10 10" width="10pt" height="10pt"${attrs}>${body}</svg>`;
}

export function run() {
  // ------------------------------------------------------- 2. a page survives
  //
  // Run first, because it is the assertion that makes the others mean anything,
  // and because it is the one that fails the day somebody edits the list by hand.
  {
    const page = measuredPage();
    const { safe, report } = sanitizeSvg(page);
    check("a page built from the measured vocabulary comes through unchanged", safe, page);
    check("…and nothing is reported dropped", report.dropped, []);
  }

  // A real page's own shapes, spelled out. The measured one above covers the
  // *names*; this covers the two constructs a hand-rolled scanner gets wrong, and
  // both are things the engine emits on every page.
  {
    const page =
      '<svg xmlns="http://www.w3.org/2000/svg" width="595pt" height="842pt" viewBox="0 0 595 842">' +
      '<defs><clipPath id="c0"><rect width="10" height="10"/></clipPath></defs>' +
      '<g transform="translate(147.98 70.34)"><path d="M0 0 L1 1 Z" fill="#000000" fill-rule="nonzero"/></g>' +
      '<a transform="translate(511 741)"><rect width="2.89" height="11.5" fill="transparent" stroke="none"/></a>' +
      '<image xlink:href="data:image/png;base64,AAA=" width="30" height="30" preserveAspectRatio="none"/>' +
      "</svg>";
    const { safe, report } = sanitizeSvg(page);
    check("a real page's own shapes come through unchanged", safe, page);
    check("…including the link hit-area", /<a transform=/.test(safe), true);
    check("…and the image", /<image xlink:href="data:image\/png;base64,AAA="/.test(safe), true);
    check("…and the glyph's path data, commas and all", /M0 0 L1 1 Z/.test(safe), true);
    check("…nothing reported", report.dropped, []);
  }

  // A PDF vectorised by `hayro-svg` for the printed box (#273): glyph outlines
  // are already flattened by the engine, and what remains of its own vocabulary
  // — a mask, a pattern, an internal fragment `use` — has to come through.
  {
    const page =
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 200" width="100" height="200">' +
      '<g clip-path="url(#c0)" mask="url(#m0)"><use xlink:href="#g0" transform="translate(1 2)" fill="#000000"/></g>' +
      '<defs id="mask"><mask id="m0" maskUnits="userSpaceOnUse"><path d="M0 0"/></mask></defs>' +
      '<defs id="shading-pattern"><pattern id="p0" patternUnits="userSpaceOnUse" patternTransform="matrix(1 0 0 1 0 0)"><use xlink:href="#s0"/></pattern></defs>' +
      '<path d="M0 0 L1 1" stroke-dasharray="1,2" stroke-dashoffset="0"/>' +
      "</svg>";
    const { safe, report } = sanitizeSvg(page);
    check("a hayro-svg page comes through unchanged", safe, page);
    check("…and nothing on it is reported dropped", report.dropped, []);
    const ext = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><use href="https://example.com/x.svg#a"/></svg>');
    notOk("a use pointing outside the page is refused", ext.safe.includes("href"));
    ok("…and said so", ext.report.dropped.some((d) => d.startsWith("use@href")));
  }

  // ------------------------------------------------------- 1. a payload dies
  {
    // The classic, and the one `innerHTML` made real.
    const hostile = [
      '<script>window.pwned = 1</script>',
      '<rect onload="window.pwned=1" width="1" height="1"/>',
      '<rect ONLOAD="window.pwned=1" width="1" height="1"/>',
      '<foreignObject width="10" height="10"><body>x</body></foreignObject>',
      '<image xlink:href="javascript:window.pwned=1" width="1" height="1"/>',
      '<image href="JaVaScRiPt:window.pwned=1" width="1" height="1"/>',
      '<image xlink:href="data:text/html;base64,PHNjcmlwdD4=" width="1" height="1"/>',
      '<a href="javascript:window.pwned=1"><rect width="1" height="1"/></a>',
      '<animate attributeName="href" values="javascript:window.pwned=1"/>',
      // #302: the URL parser drops a tab before reading the scheme.
      '<a href="java\tscript:window.pwned=1"><rect width="1" height="1"/></a>',
      '<use xlink:href="#g" onerror="window.pwned=1"/>',
      '<style>*{background:url(javascript:window.pwned=1)}</style>',
      '<iframe src="javascript:window.pwned=1"></iframe>',
    ];
    for (const payload of hostile) {
      const page = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">${payload}</svg>`;
      const { safe, report } = sanitizeSvg(page);
      const lowered = safe.toLowerCase();
      notOk(
        `no script survives: ${payload.slice(0, 44)}`,
        lowered.includes("<script") || lowered.includes("javascript:") || lowered.includes("<iframe") || lowered.includes("<style"),
      );
      notOk(
        `no event handler survives: ${payload.slice(0, 44)}`,
        /\son[a-z]+\s*=/.test(lowered),
      );
      notOk(
        `no foreign object survives: ${payload.slice(0, 44)}`,
        lowered.includes("foreignobject"),
      );
      // And it must be *reported*, not silently dropped: a sanitizer that
      // refuses things without saying so is indistinguishable from one that is
      // broken.
      ok(
        `and it says what it refused: ${payload.slice(0, 30)}`,
        report.dropped.length > 0,
      );
      // The root element always survives, so a preview pane is never emptied by
      // a payload in the middle of a page.
      ok(`the page still has a root: ${payload.slice(0, 30)}`, safe.startsWith("<svg"));
    }
  }

  // --------------------------------------- 2. an `<a>` is a navigation, not a link
  //
  // A document's `#link("…")` arrives as an `<a>` around a transparent rect, and
  // an `<a>` in a webview is a *navigation*. The destination's scheme decides
  // whether that is fine (a page on the web, opened in a new tab, the app
  // untouched) or a fault (a local file rendered inside the application's own
  // window, where the IPC bridge lives — or the application itself replaced by
  // somebody's website, with the open documents gone from the screen).
  {
    const web = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">' +
        '<a href="https://example.com/sefer"><rect width="1" height="1"/></a>' +
        "</svg>",
    );
    ok("a web link keeps its destination", web.safe.includes('href="https://example.com/sefer"'));
    ok("…and opens in a new tab, the app untouched", web.safe.includes('target="_blank"'));
    ok("…with the referrer cut", web.safe.includes('rel="noopener noreferrer"'));

    const mail = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">' +
        '<a href="mailto:rebbe@yeshiva.edu"><rect width="1" height="1"/></a>' +
        "</svg>",
    );
    ok("mailto survives", mail.safe.includes('href="mailto:rebbe@yeshiva.edu"'));

    for (const bad of [
      "file:///C:/Windows/System32/drivers/etc/hosts",
      "file:///etc/passwd",
      "blob:https://example.com/uuid",
      "data:text/html,<script>x</script>",
      "vbscript:msgbox(1)",
    ]) {
      const { safe, report } = sanitizeSvg(
        '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">' +
          `<a href="${bad}"><rect width="1" height="1"/></a>` +
          "</svg>",
      );
      notOk(`a ${bad.slice(0, 14)}… link does not survive`, safe.includes("href="));
      ok(`…and is reported: ${bad.slice(0, 20)}`, report.dropped.some((d) => d.startsWith("a@href")));
      ok("the hit area stays, so the page still lays out", safe.includes("<rect"));
    }

    // The hit area with no href (the shape Typst actually emits for an internal
    // citation jump) must not pick up target/rel — there is nothing to open.
    const bare = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">' +
        '<a transform="translate(511 741)"><rect width="2.89" height="11.5" fill="transparent" stroke="none"/></a>' +
        "</svg>",
    );
    ok("a hit-area without a destination stays exactly as it was", !bare.safe.includes("target="), bare.safe);
  }

  // The `data:image/svg+xml;base64,` case is the one that must **not** be
  // refused, and the reason is a measurement rather than a preference: it is how
  // Typst emits every SVG image a sefer contains. Refusing it would blank every
  // image in every document, which is a louder failure than the one being guarded.
  {
    const { safe } = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">' +
        '<image xlink:href="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" width="8" height="8"/>' +
        "</svg>",
    );
    ok("an SVG image is base64 data and stays", safe.includes("data:image/svg+xml;base64,"));
  }

  // The scanner's own edge cases, because a filter that mis-reads its input is a
  // filter whose failure is unpredictable.
  {
    // A `>` inside an attribute value must not end the tag early: read naively,
    // this drops everything after it and leaves a half-open element.
    const { safe } = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L1 1" fill="a>b" onload="x"/></svg>',
    );
    ok("a > inside a value does not end the tag", safe.includes('fill="a&gt;b"'));
    notOk("…and the handler after it is still refused", safe.includes("onload"));

    // A comment cannot smuggle a tag, and a CDATA section is dropped rather than
    // copied: the engine emits neither, and a CDATA section is a way of writing
    // markup that no reader of this string is looking for.
    const { safe: c } = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><!-- <script>x</script> --><rect width="1" height="1"/></svg>',
    );
    notOk("a comment does not become markup", c.includes("script"));
    ok("…and the rest of the page survives", c.includes("<rect"));
    const { safe: d } = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><![CDATA[<script>x</script>]]><rect width="1" height="1"/></svg>',
    );
    notOk("a CDATA section is dropped, not copied", d.includes("script"));

    // An unterminated tag drops the rest rather than guessing.
    const { safe: u, report } = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" onload="x"',
    );
    notOk("an unterminated tag does not emit half of itself", u.includes("onload"));
    ok("…and is reported", report.dropped.includes("unterminated-tag"));

    // Text passes through verbatim, and a bare `&` is not mangled: Typst escaped
    // the text on the way out and re-escaping it here would show the reader
    // `&amp;` where the document says `&`.
    const { safe: t } = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><text x="1" y="2">שלום &amp; עולם</text></svg>',
    );
    ok("text passes through as it was written", t.includes("שלום &amp; עולם"));
  }

  // ------------------------------------------ 3. the lists agree with themselves
  {
    // The generated lists are the measured ones, so the copies here cannot have
    // been widened by hand round the generator.
    for (const name of SVG_ELEMENTS) {
      ok(`${name} is allowed`, SAFE_SVG_ELEMENTS.has(name));
    }
    for (const name of SVG_ATTRIBUTES) {
      ok(`${name} is allowed`, SAFE_SVG_ATTRIBUTES.has(name));
    }
    // And nothing is on both lists, which is the only way a name could be
    // refused and permitted at once depending on which set is asked first.
    for (const name of DENIED_SVG_ELEMENTS) {
      notOk(`${name} is not also allowed`, SAFE_SVG_ELEMENTS.has(name));
    }
    // The floors. An allow-list that emptied passes every payload assertion
    // above, because refusing everything refuses every payload.
    ok(`elements: ${SAFE_SVG_ELEMENTS.size}`, SAFE_SVG_ELEMENTS.size >= 8);
    ok(`attributes: ${SAFE_SVG_ATTRIBUTES.size}`, SAFE_SVG_ATTRIBUTES.size >= 15);
    ok(
      "the link hit-area is allowed, or every link in every document disappears",
      SAFE_SVG_ELEMENTS.has("a"),
    );
  }
}
