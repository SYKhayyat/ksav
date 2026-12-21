//! The prelude's own registers, read off its parse, for the writers that print
//! without it.
//!
//! What Ksav's page looks like is decided once, in the prelude's `_mk_defaults`
//! and `_hd_defaults`. The TeX writers take their values from here rather than
//! keep a second copy that can drift from it (#361).

use std::sync::OnceLock;

use typst::syntax::ast;

/// The dictionary a top-level `#let name = (…)` of the prelude binds.
pub(super) fn register(name: &str) -> Option<ast::Dict<'static>> {
    let markup = crate::lang::prelude::prelude_source()
        .root()
        .cast::<ast::Markup>()?;
    markup.exprs().find_map(|expr| match expr {
        ast::Expr::LetBinding(b) => match (b.kind(), b.init()) {
            (
                ast::LetBindingKind::Normal(ast::Pattern::Normal(ast::Expr::Ident(n))),
                Some(ast::Expr::Dict(dict)),
            ) if n.as_str() == name => Some(dict),
            _ => None,
        },
        _ => None,
    })
}

/// A heading level's type size and the space above and below it, each as a
/// multiple of the body size.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HeadingLook {
    pub size: f64,
    pub above: f64,
    pub below: f64,
}

/// The heading ramp, level 1 first.
///
/// The register's ems are of the size Typst's own heading rule has already set
/// ([`native_scale`]), so level 1's `1.6em` prints at 2.24 times the body.
#[must_use]
pub fn headings() -> &'static [HeadingLook] {
    static RAMP: OnceLock<Vec<HeadingLook>> = OnceLock::new();
    RAMP.get_or_init(|| {
        let (sizes, above, below) = (ems("גודל"), ems("ריווח_לפני"), ems("ריווח_אחרי"));
        sizes
            .iter()
            .zip(&above)
            .zip(&below)
            .enumerate()
            .map(|(i, ((size, above), below))| {
                let of_body = |em: &f64| (em * native_scale(i + 1) * 1e4).round() / 1e4;
                HeadingLook {
                    size: of_body(size),
                    above: of_body(above),
                    below: of_body(below),
                }
            })
            .collect()
    })
}

/// The scale Typst's built-in heading rule sets a level in before any show rule
/// of Ksav's runs (`typst-library`, `HeadingElem`'s `ShowSet`).
fn native_scale(level: usize) -> f64 {
    match level {
        1 => 1.4,
        2 => 1.2,
        _ => 1.0,
    }
}

/// One per-level knob of `_hd_defaults`, in em.
fn ems(knob: &str) -> Vec<f64> {
    let ramp = register("_hd_defaults")
        .into_iter()
        .flat_map(|d| d.items())
        .find_map(|item| match item {
            ast::DictItem::Named(n) if n.name().as_str() == knob => match n.expr() {
                ast::Expr::Array(a) => Some(a),
                _ => None,
            },
            _ => None,
        });
    ramp.into_iter()
        .flat_map(|a| a.items())
        .filter_map(|item| match item {
            ast::ArrayItem::Pos(ast::Expr::Numeric(n)) => match n.get() {
                (v, ast::Unit::Em) => Some(v),
                _ => None,
            },
            _ => None,
        })
        .collect()
}
