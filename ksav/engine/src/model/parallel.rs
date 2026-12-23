//! Parallel texts: two flows printed side by side in pairs (#277).
//!
//! A parallel pair is a leading document that names the other side, or one
//! document that carries both sides. The pairing is by named chunk anchors
//! (`#עוגן("id")`, a block-level anchor) or, when the document does not name
//! them, by the order of the top-level blocks.
//!
//! The model keeps both sides when it can: the left side is the leading
//! document and the right side is the named document once its part is on the
//! request. What each engine does with the pair is the capability table's
//! business: LaTeX prints it as reledpar's paired sides, ConTeXt sets a pair
//! of columns per paired chunk, and Typst sets the two flows beside each
//! other; neither the last two synchronises across pages, and both say so.

use super::{Anchor, Block, BlockKind, Flow, Gap, Parallel, ParallelAnchoring};

/// One chunk of one side: what stands between two chunk boundaries.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Chunk {
    /// The chunk's name from `#עוגן`, when it has one.
    pub name: Option<String>,
    pub blocks: Vec<Block>,
}

impl Chunk {
    fn flow(&self) -> Flow {
        Flow {
            blocks: self.blocks.clone(),
            tail: Gap::None,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.blocks.is_empty()
    }
}

/// A side's chunks, in the order they stand in the document.
///
/// In block order every top-level block that prints is a chunk of its own.
/// Under named anchors a chunk starts at each `#עוגן`; blocks before the first
/// anchor belong to an unnamed chunk, so a document that named only some chunks
/// still has all of its text.
#[must_use]
pub fn chunks(flow: &Flow, anchoring: ParallelAnchoring) -> Vec<Chunk> {
    let mut out: Vec<Chunk> = Vec::new();
    match anchoring {
        ParallelAnchoring::Blocks => {
            for block in &flow.blocks {
                if prints(block) {
                    out.push(Chunk {
                        name: None,
                        blocks: vec![block.clone()],
                    });
                }
            }
        }
        ParallelAnchoring::Anchors => {
            let mut current: Option<Chunk> = None;
            for block in &flow.blocks {
                if let BlockKind::Anchor(Anchor { name }) = &block.kind {
                    if let Some(chunk) = current.take() {
                        out.push(chunk);
                    }
                    current = Some(Chunk {
                        name: Some(name.clone()),
                        blocks: Vec::new(),
                    });
                } else if prints(block) {
                    current
                        .get_or_insert_with(Chunk::default)
                        .blocks
                        .push(block.clone());
                }
            }
            if let Some(chunk) = current {
                if !chunk.is_empty() || chunk.name.is_some() {
                    out.push(chunk);
                }
            }
        }
    }
    out
}

/// Whether a top-level block belongs to a chunk: the declarations and markers
/// between the text are not text of their own.
fn prints(block: &Block) -> bool {
    !matches!(
        block.kind,
        BlockKind::Channel(_)
            | BlockKind::Region(_)
            | BlockKind::Define(_)
            | BlockKind::Anchor(_)
            | BlockKind::Parallel(_)
    )
}

/// The two sides as pairs, left paired with right.
///
/// Under block order the nth left chunk pairs with the nth right chunk, and the
/// longer side's remaining chunks pair with empty ones. Under named anchors a
/// name pairs with the same name wherever the other side put it; a name only one
/// side has falls back to the next unused chunk of the other side, so nothing is
/// dropped in silence.
#[must_use]
pub fn pairs(left: &Flow, right: &Flow, anchoring: ParallelAnchoring) -> Vec<(Chunk, Chunk)> {
    let left_chunks = chunks(left, anchoring);
    let right_chunks = chunks(right, anchoring);
    let mut used = vec![false; right_chunks.len()];
    // Named chunks pair with the same name first, over the whole side: an
    // unmatched chunk must not take the slot of a chunk whose counterpart
    // stands later, or the two texts are paired with the wrong paragraph.
    let mut named: Vec<Option<usize>> = vec![None; left_chunks.len()];
    if anchoring == ParallelAnchoring::Anchors {
        for (i, left_chunk) in left_chunks.iter().enumerate() {
            let Some(name) = &left_chunk.name else {
                continue;
            };
            if let Some(j) = right_chunks
                .iter()
                .enumerate()
                .position(|(j, r)| !used[j] && r.name.as_deref() == Some(name.as_str()))
            {
                used[j] = true;
                named[i] = Some(j);
            }
        }
    }
    let mut next = 0usize;
    let mut out = Vec::new();
    for (i, left_chunk) in left_chunks.into_iter().enumerate() {
        let matched = named[i].or_else(|| {
            let found = (next..right_chunks.len()).find(|&j| !used[j]);
            if let Some(j) = found {
                used[j] = true;
                next = j + 1;
            }
            found
        });
        match matched {
            Some(j) => out.push((left_chunk, right_chunks[j].clone())),
            None => out.push((left_chunk, Chunk::default())),
        }
    }
    for (i, right_chunk) in right_chunks.into_iter().enumerate() {
        if !used[i] {
            out.push((Chunk::default(), right_chunk));
        }
    }
    out
}

/// The left side of a two-document parallel declaration: everything in the
/// leading document except the declaration itself.
#[must_use]
pub fn left_of(flow: &Flow) -> Flow {
    let blocks = flow
        .blocks
        .iter()
        .filter(
            |b| !matches!(&b.kind, BlockKind::Parallel(p) if p.other.is_some() && p.left.is_none()),
        )
        .cloned()
        .collect();
    Flow {
        blocks,
        tail: if flow.tail == Gap::None {
            Gap::None
        } else {
            flow.tail
        },
    }
}

/// A flow whose two-document `#מקביל("other.ksav", …)` declaration is replaced
/// by one parallel node carrying both sides, so the emitters have one shape to
/// print.
///
/// `require_right` leaves a document whose right side was not handed over as it
/// was written: the Typst layout of a leading document alone is the leading
/// document, while the TeX writers can still say the right side is empty.
#[must_use]
pub fn apply_declaration(flow: &Flow, require_right: bool) -> Option<Flow> {
    let declaration = flow.blocks.iter().find_map(|block| match &block.kind {
        BlockKind::Parallel(p) if p.other.is_some() && p.left.is_none() => Some((block, p)),
        _ => None,
    })?;
    let (block, parallel) = declaration;
    if require_right && parallel.right.is_none() {
        return None;
    }
    let left = left_of(flow);
    let mut p = parallel.clone();
    p.left = Some(left);
    if p.right.is_none() {
        p.right = Some(Flow::default());
    }
    Some(Flow {
        blocks: vec![Block {
            gap: block.gap,
            span: block.span,
            kind: BlockKind::Parallel(p),
        }],
        tail: flow.tail,
    })
}

/// Both sides of a parallel node as flows, for writers that print them.
#[must_use]
pub fn sides(parallel: &Parallel) -> (Flow, Flow) {
    (
        parallel.left.clone().unwrap_or_default(),
        parallel.right.clone().unwrap_or_default(),
    )
}

/// A chunk's flow, for a writer that prints one chunk at a time.
#[must_use]
pub fn chunk_flow(chunk: &Chunk) -> Flow {
    chunk.flow()
}
