//! Colours, strokes and alignments: the settings that are Typst expressions
//! and still plain values (#268).
//!
//! `rgb("#2563eb")`, `red`, `luma(150)`, `1pt + red` and `center` are what a
//! writer puts in `צבע:`, `מסגרת:` and `יישור:`. Read here once, for a
//! document's own settings (`lower.rs`) and for the prelude's look register
//! (`latex.rs`), so one spelling cannot mean two things.
//!
//! Only a colour every engine can print is read: an opaque one. Anything else
//! (an alpha, `red.lighten(20%)`, a gradient) is left to Typst as source.

use std::str::FromStr;

use typst::syntax::ast::{self, AstNode};
use typst::visualize::Color;

use super::{Align, Colour, Measure, Unit, Value};

/// A colour, a stroke or an alignment; nothing for any other expression.
pub(super) fn value(expr: ast::Expr) -> Option<Value> {
    if let ast::Expr::Ident(name) = expr {
        if let Some(align) = Align::read(name.as_str()) {
            return Some(Value::Align(align));
        }
    }
    if let Some((width, colour)) = stroke(expr) {
        return Some(Value::Stroke(width, colour));
    }
    colour(expr).map(Value::Colour)
}

/// The names of Typst's own that an expression [`value`] reads leans on. A
/// document that binds one of them means its own.
pub(super) fn names(expr: ast::Expr) -> Vec<&str> {
    match expr {
        ast::Expr::Ident(name) => vec![name.as_str()],
        ast::Expr::FuncCall(call) => names(call.callee()),
        ast::Expr::Binary(b) => [names(b.lhs()), names(b.rhs())].concat(),
        _ => Vec::new(),
    }
}

/// `1pt + red`, either way round.
pub(super) fn stroke(expr: ast::Expr) -> Option<(Measure, Colour)> {
    let ast::Expr::Binary(sum) = expr else {
        return None;
    };
    if sum.op() != ast::BinOp::Add {
        return None;
    }
    let (width, paint) = match (sum.lhs(), sum.rhs()) {
        (ast::Expr::Numeric(w), c) | (c, ast::Expr::Numeric(w)) => (w, c),
        _ => return None,
    };
    let width = measure(width)?;
    // A stroke's width is a length: `50% + red` is Typst's error to report.
    let length = matches!(
        width.unit,
        Unit::Pt | Unit::Mm | Unit::Cm | Unit::In | Unit::Em
    );
    length.then_some(())?;
    Some((width, colour(paint)?))
}

/// An opaque colour, by name or by `rgb(…)` or `luma(…)`.
pub(super) fn colour(expr: ast::Expr) -> Option<Colour> {
    let hex = match expr {
        ast::Expr::Ident(name) => named(name.as_str())?.to_hex().to_string(),
        ast::Expr::FuncCall(call) => {
            let ast::Expr::Ident(callee) = call.callee() else {
                return None;
            };
            let args = call
                .args()
                .items()
                .map(|arg| match arg {
                    ast::Arg::Pos(expr) => Some(expr),
                    _ => None,
                })
                .collect::<Option<Vec<_>>>()?;
            match (callee.as_str(), args.as_slice()) {
                ("rgb", [ast::Expr::Str(s)]) => {
                    Color::from_str(s.get().as_str()).ok()?.to_hex().to_string()
                }
                ("rgb", [r, g, b]) => hex(channel(*r)?, channel(*g)?, channel(*b)?),
                ("luma", [grey]) => {
                    let grey = channel(*grey)?;
                    hex(grey, grey, grey)
                }
                _ => return None,
            }
        }
        _ => return None,
    };
    // Typst writes an alpha as a fourth pair.
    let hex = hex.strip_prefix('#').filter(|h| h.len() == 6)?;
    Some(Colour {
        source: expr.to_untyped().full_text().to_string(),
        hex: hex.to_ascii_uppercase(),
    })
}

fn hex(r: u8, g: u8, b: u8) -> String {
    format!("#{r:02x}{g:02x}{b:02x}")
}

/// One channel, `0` to `255` or `0%` to `100%`.
fn channel(expr: ast::Expr) -> Option<u8> {
    match expr {
        ast::Expr::Int(n) => u8::try_from(n.get()).ok(),
        ast::Expr::Numeric(n) => match n.get() {
            (v, ast::Unit::Percent) if (0.0..=100.0).contains(&v) => {
                Some((v / 100.0 * 255.0).round() as u8)
            }
            _ => None,
        },
        _ => None,
    }
}

/// Typst's named colours.
fn named(name: &str) -> Option<Color> {
    Some(match name {
        "black" => Color::BLACK,
        "gray" => Color::GRAY,
        "silver" => Color::SILVER,
        "white" => Color::WHITE,
        "navy" => Color::NAVY,
        "blue" => Color::BLUE,
        "aqua" => Color::AQUA,
        "teal" => Color::TEAL,
        "eastern" => Color::EASTERN,
        "purple" => Color::PURPLE,
        "fuchsia" => Color::FUCHSIA,
        "maroon" => Color::MAROON,
        "red" => Color::RED,
        "orange" => Color::ORANGE,
        "yellow" => Color::YELLOW,
        "olive" => Color::OLIVE,
        "green" => Color::GREEN,
        "lime" => Color::LIME,
        _ => return None,
    })
}

/// A number with its unit, as the model keeps it.
pub(super) fn measure(n: ast::Numeric) -> Option<Measure> {
    let (value, unit) = n.get();
    value.is_finite().then_some(Measure {
        value,
        unit: match unit {
            ast::Unit::Pt => Unit::Pt,
            ast::Unit::Mm => Unit::Mm,
            ast::Unit::Cm => Unit::Cm,
            ast::Unit::In => Unit::In,
            ast::Unit::Em => Unit::Em,
            ast::Unit::Percent => Unit::Percent,
            ast::Unit::Fr => Unit::Fraction,
            ast::Unit::Deg => Unit::Deg,
            ast::Unit::Rad => Unit::Rad,
        },
    })
}
