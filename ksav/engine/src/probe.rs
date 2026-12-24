//! Render probe — read the *laid-out* document, not just "did it compile".
//!
//! Every apparatus bug in Ksav so far (orphaned tier numbers, sidenotes clumping
//! at the top of the column, a second section reprinting the first section's
//! notes, per-page bands dropping their deepest tier) compiled perfectly and was
//! wrong on the page. `compile().ok()` cannot see any of that.
//!
//! This module walks the laid-out `PagedDocument` and returns every text run with
//! its page, its absolute position on that page, and its font size — so a test can
//! assert *where words actually landed*. It is the only honest way to test a
//! typesetting apparatus.

use typst::layout::Size;
use typst::layout::{Frame, FrameItem, Point};
use typst::text::FontStyle;
use typst::visualize::{Geometry, Paint};
use typst_layout::PagedDocument;

/// One laid-out run of text, positioned on its page.
#[derive(Debug, Clone)]
pub struct TextRun {
    /// 1-based page number.
    pub page: usize,
    /// Absolute position on the page, in points, from the top-left corner.
    pub x: f64,
    pub y: f64,
    /// Font size in points (identifies which apparatus tier a run belongs to).
    pub size: f64,
    /// Advance width of the run, in points.
    ///
    /// Without it there is no way to ask where a run *starts* in a
    /// right-to-left document: `x` is the left edge, which for Hebrew is the
    /// end. Two runs of the same words at different font sizes have different
    /// left edges for reasons that have nothing to do with placement, so an
    /// indent assertion written against `x` alone measures the width of the
    /// text and calls it a margin.
    pub width: f64,
    /// The text of the run.
    pub text: String,
    /// The typographic family the glyphs actually came from.
    ///
    /// Which face a run was set in is the only way to ask whether a *style*
    /// applied. `#נטוי[…]` is `emph`, and emphasis is a request: Typst looks for
    /// an italic face in the family in force and, in a Hebrew family that ships
    /// only a regular, finds none — so the words come out upright and nothing
    /// anywhere says the request was refused. That is exactly the report
    /// *"italic does not apply"*, and until now the probe could not tell the
    /// difference between a style that was ignored and a style that never ran.
    pub font: String,
    /// True when the face is an italic or oblique one.
    pub italic: bool,
    /// The face's weight, 400 for regular and 700 for bold.
    pub weight: u16,
    /// The colour the words were set in, as `#rrggbb`, or empty for a gradient
    /// or a pattern.
    ///
    /// **The colour of *text* was invisible to every test in this repository.**
    /// `fills` reads filled shapes — a highlight, a cell background, a rule —
    /// and a coloured word is none of those: it is a glyph with a paint on it.
    /// So `#הגדרות_הערות(צבע: red)` against `#הגדרות_הערות(צבע: blue)` came back
    /// *no difference*, which is byte-for-byte what a passing test looks like,
    /// and the whole `צבע` column of every settings dictionary read as dead.
    ///
    /// This is the third kind of thing that turned out to be invisible here, and
    /// the lesson each time is the same one: before writing a test about
    /// something drawn, check that the instrument can see it at all.
    pub fill: String,
}

/// Every positioned text run in the document, in layout order.
pub fn text_runs(doc: &PagedDocument) -> Vec<TextRun> {
    let mut out = Vec::new();
    for (i, page) in doc.pages().iter().enumerate() {
        walk(&page.frame, Point::zero(), i + 1, &mut out);
    }
    out
}

fn walk(frame: &Frame, origin: Point, page: usize, out: &mut Vec<TextRun>) {
    for (pos, item) in frame.items() {
        let at = origin + *pos;
        match item {
            FrameItem::Group(g) => {
                // A group's own transform can move its contents; for the assertions
                // we make (same line? which page? above/below?) the translation is
                // what matters, and that is already carried by `pos`.
                walk(&g.frame, at, page, out);
            }
            FrameItem::Text(t) => {
                let info = t.font.font().info();
                out.push(TextRun {
                    page,
                    x: at.x.to_pt(),
                    y: at.y.to_pt(),
                    size: t.size.to_pt(),
                    width: t.width().to_pt(),
                    text: t.text.to_string(),
                    font: info.family.clone(),
                    italic: info.variant.style != FontStyle::Normal,
                    weight: info.variant.weight.to_number(),
                    fill: match &t.fill {
                        Paint::Solid(c) => {
                            let [r, g, b, _] = c.to_vec4_u8();
                            format!("#{r:02x}{g:02x}{b:02x}")
                        }
                        _ => String::new(),
                    },
                })
            }
            _ => {}
        }
    }
}

/// One filled shape on the page: a highlight, a cell background, a rule.
#[derive(Debug, Clone)]
pub struct Fill {
    /// 1-based page number.
    pub page: usize,
    /// The rectangle's width and height, in points.
    ///
    /// Added for #70 and the reason is that `y` alone cannot answer the
    /// question that issue asks. A `fill` that spans a page break **starts
    /// above** the last line of text and ends below it, so a probe holding only
    /// the origin reports a box that begins in the right place and is silent
    /// about the part nobody can see — which is precisely the part the
    /// forwarded report was about. An origin is not a shape.
    pub width: f64,
    pub height: f64,
    /// Absolute position on the page, in points, from the top-left corner.
    pub x: f64,
    pub y: f64,
    /// The fill colour as `#rrggbb`, lowercase, alpha dropped.
    ///
    /// Alpha is dropped because a highlight is drawn semi-transparent and the
    /// question a test asks is *which colour*, not how much of it. Comparing
    /// eight hex digits would make every assertion depend on Typst's default
    /// opacity as well as on the colour the writer asked for.
    pub colour: String,
}

/// Every filled shape in the document, in layout order.
///
/// The half of the page `text_runs` cannot see. `#סימון(צבע: …)` puts no text on
/// the page at all — it puts a rectangle behind text that was going to be there
/// anyway — so a test written against the runs cannot tell a highlight that
/// applied from one that was silently dropped.
pub fn fills(doc: &PagedDocument) -> Vec<Fill> {
    let mut out = Vec::new();
    for (i, page) in doc.pages().iter().enumerate() {
        walk_fills(&page.frame, Point::zero(), i + 1, &mut out);
    }
    out
}

/// The extent of a shape, in points, from whatever geometry it is.
///
/// `Shape` carries a `Geometry` and not a size, and the three cases are three
/// different questions. A `Rect` has one. A `Line` is **relative to its own
/// position**, so its width and height are the differences to its endpoint —
/// and taking `abs` is what makes a line drawn right-to-left report a positive
/// extent rather than a negative one, which is the sort of thing that turns a
/// measurement into an assertion about nothing. A `Curve` is not measured
/// here: a border that curves is a thing a writer has asked for on purpose, and
/// reporting zero for it would be a lie in the other direction.
fn bounding(g: &Geometry) -> Size {
    match g {
        // `abs` on a rect as well, and this is not defensive: a
        // right-to-left box of `width: 100%` is emitted by Typst as a rect with
        // a **negative** `size.x` and an origin already moved to the other
        // edge, and the first version of this reported `-28.3` — a width of
        // minus twenty-eight point three — for the block it was measuring. An
        // extent is a magnitude. A negative one is a coordinate that has been
        // asked a question about size.
        Geometry::Rect(size) => Size::new(size.x.abs(), size.y.abs()),
        Geometry::Line(to) => Size::new(to.x.abs(), to.y.abs()),
        Geometry::Curve(_) => Size::zero(),
    }
}

fn walk_fills(frame: &Frame, origin: Point, page: usize, out: &mut Vec<Fill>) {
    for (pos, item) in frame.items() {
        let at = origin + *pos;
        match item {
            FrameItem::Group(g) => walk_fills(&g.frame, at, page, out),
            FrameItem::Shape(shape, _) => {
                let Some(Paint::Solid(colour)) = shape.fill.as_ref() else {
                    continue;
                };
                let [r, g, b, _] = colour.to_vec4_u8();
                let extent = bounding(&shape.geometry);
                out.push(Fill {
                    page,
                    x: at.x.to_pt(),
                    y: at.y.to_pt(),
                    width: extent.x.to_pt(),
                    height: extent.y.to_pt(),
                    colour: format!("#{r:02x}{g:02x}{b:02x}"),
                });
            }
            _ => {}
        }
    }
}

/// One stroked line on the page: a rule, an underline, a strike, a border.
#[derive(Debug, Clone, PartialEq)]
pub struct Stroke {
    /// 1-based page number.
    pub page: usize,
    /// How far the segment runs, in points, and in which direction.
    ///
    /// The same gap as [`Fill::width`]: a border segment is asked about by
    /// where it *ends*, and a stroke that begins at a sensible place and runs
    /// off the page is a different thing from one that stays put.
    pub width: f64,
    pub height: f64,
    /// Absolute position on the page, in points, from the top-left corner.
    pub x: f64,
    pub y: f64,
    /// The stroke colour as `#rrggbb`, lowercase, alpha dropped — as `Fill`.
    pub colour: String,
    /// How thick it is drawn, in points.
    pub thickness: f64,
}

/// Every stroked shape in the document, in layout order.
///
/// The other half of what `text_runs` cannot see, and it was missing entirely.
/// `fills` reads `shape.fill`, so it finds a highlight — a rectangle *filled*
/// behind the words — and finds nothing at all for a line, which Typst draws as
/// a stroked shape with no fill. That covers `#קו_תחתון`, `#קו_חוצה`,
/// `#קו_מפריד` and every border a block draws, none of which any test could
/// previously see: a strike that silently stopped being drawn passed every
/// assertion in this repository, because the words it goes through are still
/// there and the run reports nothing about the line.
pub fn strokes(doc: &PagedDocument) -> Vec<Stroke> {
    let mut out = Vec::new();
    for (i, page) in doc.pages().iter().enumerate() {
        walk_strokes(&page.frame, Point::zero(), i + 1, &mut out);
    }
    out
}

fn walk_strokes(frame: &Frame, origin: Point, page: usize, out: &mut Vec<Stroke>) {
    for (pos, item) in frame.items() {
        let at = origin + *pos;
        match item {
            FrameItem::Group(g) => walk_strokes(&g.frame, at, page, out),
            FrameItem::Shape(shape, _) => {
                let Some(stroke) = shape.stroke.as_ref() else {
                    continue;
                };
                let Paint::Solid(colour) = &stroke.paint else {
                    continue;
                };
                let [r, g, b, _] = colour.to_vec4_u8();
                let extent = bounding(&shape.geometry);
                out.push(Stroke {
                    page,
                    x: at.x.to_pt(),
                    y: at.y.to_pt(),
                    width: extent.x.to_pt(),
                    height: extent.y.to_pt(),
                    colour: format!("#{r:02x}{g:02x}{b:02x}"),
                    thickness: stroke.thickness.to_pt(),
                });
            }
            _ => {}
        }
    }
}

/// One picture on the page, where it landed and how big it came out.
#[derive(Debug, Clone, PartialEq)]
pub struct Picture {
    /// 1-based page number.
    pub page: usize,
    /// Absolute position on the page, in points, from the top-left corner.
    pub x: f64,
    pub y: f64,
    /// The size it was drawn at, in points.
    pub width: f64,
    pub height: f64,
}

/// Every picture in the document, in layout order.
///
/// The third thing `text_runs` cannot see, and it was missing for the same
/// reason `strokes` was: a picture is neither a glyph nor a shape. So no test in
/// this repository could ask where a picture landed or how wide it came out —
/// which is how `#תמונה(…, יישור: …)` was accepted and ignored for as long as
/// the command has existed, with a test beside it asserting only that the
/// document still compiled and the caption still printed.
pub fn pictures(doc: &PagedDocument) -> Vec<Picture> {
    let mut out = Vec::new();
    for (i, page) in doc.pages().iter().enumerate() {
        walk_pictures(&page.frame, Point::zero(), i + 1, &mut out);
    }
    out
}

fn walk_pictures(frame: &Frame, origin: Point, page: usize, out: &mut Vec<Picture>) {
    for (pos, item) in frame.items() {
        let at = origin + *pos;
        match item {
            FrameItem::Group(g) => walk_pictures(&g.frame, at, page, out),
            FrameItem::Image(_, size, _) => out.push(Picture {
                page,
                x: at.x.to_pt(),
                y: at.y.to_pt(),
                width: size.x.to_pt(),
                height: size.y.to_pt(),
            }),
            _ => {}
        }
    }
}

/// Each page's (width, height) in points — so a test can assert that nothing
/// (apparatus, page number) was laid out past the edge of the paper.
pub fn page_sizes(doc: &PagedDocument) -> Vec<(f64, f64)> {
    doc.pages()
        .iter()
        .map(|p| {
            let s = p.frame.size();
            (s.x.to_pt(), s.y.to_pt())
        })
        .collect()
}

/// Runs grouped into visual lines: same page, y within `tol` points.
/// Returns each line's text joined in x order appropriate to the run order.
pub fn lines(runs: &[TextRun], tol: f64) -> Vec<Line> {
    let mut ls: Vec<Line> = Vec::new();
    for r in runs {
        match ls
            .iter_mut()
            .find(|l| l.page == r.page && (l.y - r.y).abs() <= tol)
        {
            Some(l) => {
                l.reading.push_str(&r.text);
                l.runs.push(r.clone());
                // keep the line's y as the topmost run's y
                if r.y < l.y {
                    l.y = r.y;
                }
            }
            None => ls.push(Line {
                page: r.page,
                y: r.y,
                reading: r.text.clone(),
                runs: vec![r.clone()],
            }),
        }
    }
    for l in &mut ls {
        l.runs
            .sort_by(|a, b| a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal));
    }
    ls.sort_by_key(|a| (a.page, ord(a.y)));
    ls
}

fn ord(v: f64) -> i64 {
    (v * 100.0) as i64
}

/// A visual line of text on a page.
#[derive(Debug, Clone)]
pub struct Line {
    pub page: usize,
    pub y: f64,
    pub runs: Vec<TextRun>,
    /// The line's text in **reading** order, which is walk order.
    ///
    /// `runs` is sorted by `x`, so `text()` reads a Hebrew line backwards and
    /// every test that uses it matches on a substring inside one run. That held
    /// for as long as a phrase was one run.
    ///
    /// It stops holding the moment anything boxes part of a line — and the
    /// synthetic oblique boxes every *word*, because a sheared frame is a block
    /// and one box around a passage is an unbreakable slab. So an italic phrase
    /// is one run per word, no run holds the phrase, and `contains` said no
    /// about words that are plainly on the page. It has been true of `#נטוי`
    /// since it was written; it became true of every configured slant when those
    /// started rendering.
    ///
    /// Typst lays a paragraph out in logical order and expresses bidi as
    /// *positions*, so the order the runs arrive in is the order they are read
    /// in, for Hebrew as for English — the same fact `pagetext` is built on.
    /// This is that string, kept as the runs come in and before they are sorted.
    pub reading: String,
}

impl Line {
    /// The line's text, in **reading** order.
    ///
    /// It used to be in `x` order, documented as *"so RTL reads reversed — match
    /// on substrings"*. That worked for as long as a Hebrew phrase arrived as one
    /// run: the run's own text is logical, so a substring of it was findable
    /// wherever the run sat in the joined string.
    ///
    /// A phrase is not always one run. The synthetic oblique boxes every *word*
    /// — a sheared frame is a block, and one box around a passage is an
    /// unbreakable slab — so an italic phrase is one run per word, and joining
    /// those by `x` prints a Hebrew sentence backwards. Three tests asked for
    /// text that was plainly on the page and were told it was not there.
    ///
    /// Reading order is walk order: Typst lays a paragraph out in logical order
    /// and expresses bidi as *positions*, which is the fact `pagetext` — the
    /// printed-page search — is built on. `runs` stays sorted by `x`, because
    /// that is what a positional assertion wants.
    ///
    /// There used to be a `logical_text` beside this, documented as giving "the
    /// line's text in layout (logical) order". It sorted the runs by `x` — which
    /// is what this used to do — so the two returned the same string for every
    /// input, in a *shipping library*, with a doc comment claiming otherwise.
    /// This is that function, finally doing what its name said.
    pub fn text(&self) -> String {
        self.reading.clone()
    }
    /// Is this phrase on this line?
    ///
    /// Asked of the line and not of a run, because a phrase is not a run: a
    /// slanted one is a run per word. See [`Line::reading`].
    pub fn contains(&self, needle: &str) -> bool {
        self.reading.contains(needle) || self.runs.iter().any(|r| r.text.contains(needle))
    }
}

/// Compile a body with the given config and return the laid-out pages, or the
/// diagnostics if it failed. Test helper.
pub fn layout(body: &str, cfg: &crate::DocConfig) -> Result<PagedDocument, Vec<crate::Diagnostic>> {
    crate::compile_doc(body, cfg)
}

/// Lay out a **whole Typst document** — no Ksav assembly, no prelude resolver.
///
/// The one caller is `tests/assemble.rs`, and the one question is whether what
/// "export .typ" writes is still a document. A compile imports the prelude as a
/// file; the export inlines it. Those are two arrangements of one prelude, and
/// the compiled one would go on working perfectly if the exported one quietly
/// stopped being self-contained — which is a failure with no symptom until
/// somebody opens the file somewhere else.
pub fn layout_plain(source: &str) -> Result<PagedDocument, Vec<crate::Diagnostic>> {
    crate::layout_plain(source)
}

/// A whole Typst document **plus the files it imports** — the compact export's
/// arrangement (#130), where the prelude is a sibling `ksav.typ` rather than an
/// inlined block.
pub fn layout_with_files(
    source: &str,
    files: &[(&str, &str)],
) -> Result<PagedDocument, Vec<crate::Diagnostic>> {
    crate::layout_plain_with_files(source, files)
}

/// Characters in the laid-out document that no available font could draw.
///
/// Typst shapes a character with no glyph to glyph id 0 (`.notdef`) and draws
/// the face's empty box. It emits no warning for that, so a sefer with an
/// emoji, a rare symbol or a letter from a script none of the bundled faces
/// carries silently prints a tofu box. This is the same walk as [`text_runs`],
/// reading the glyph ids it already has in hand.
pub fn missing_glyphs(doc: &PagedDocument) -> Vec<char> {
    fn ignorable(c: char) -> bool {
        c.is_control()
            || c.is_whitespace()
            || matches!(
                c,
                '\u{200b}'..='\u{200f}'
                    | '\u{202a}'..='\u{202e}'
                    | '\u{2060}'..='\u{2069}'
                    | '\u{fe00}'..='\u{fe0f}'
                    | '\u{feff}'
            )
    }
    fn walk(frame: &Frame, out: &mut Vec<char>) {
        for (_, item) in frame.items() {
            match item {
                FrameItem::Group(g) => walk(&g.frame, out),
                FrameItem::Text(t) => {
                    for glyph in &t.glyphs {
                        if glyph.id != 0 {
                            continue;
                        }
                        if let Some(slice) = t.text.get(glyph.range()) {
                            for c in slice.chars() {
                                if !ignorable(c) && !out.contains(&c) {
                                    out.push(c);
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    for page in doc.pages() {
        walk(&page.frame, &mut out);
    }
    out
}
