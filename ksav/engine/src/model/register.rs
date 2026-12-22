//! The prelude's own registers, read off its parse, for the writers that print
//! without it.
//!
//! What Ksav's page looks like is decided once, in the prelude's `_mk_defaults`
//! and `_hd_defaults`. The TeX writers take their values from here rather than
//! keep a second copy that can drift from it (#361).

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
