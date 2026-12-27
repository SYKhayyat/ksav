//! One integration-test binary for the engine.
//!
//! Every test file under `tests/` is a module here instead of its own crate.
//! Before this, Cargo linked 124 separate binaries against the whole Typst
//! compiler on every build. `autotests = false` in Cargo.toml keeps the other
//! `.rs` files in this directory from being discovered as targets on their own.
//!
//! The handful of files that mutate process-wide environment variables live in
//! `tests/isolated.rs`, where every test holds one process lock so they cannot
//! race each other. They stay in their own binary so their environment does not
//! leak into the parallel tests here.

mod common;

mod apparatus;
mod apparatus_cost;
mod apparatus_golden;
mod apparatus_marks;
mod assemble;
mod asset_names;
mod assets;
mod atom_cut;
mod berech;
mod binding;
#[path = "block-extent.rs"]
mod block_extent;
mod body_streams;
mod budget;
mod build;
mod capability;
mod channels;
mod children;
mod chooser;
mod cli;
mod command_look;
mod companion_volume;
mod compile_curve;
mod containers;
mod context;
mod cross_file_notes;
mod deep_link;
mod deferred_notes;
mod delimiters;
mod dev_origin;
mod diagnostics_corpus;
mod docfile_oracle;
mod english_commands;
mod entry_address;
mod facts;
mod font_render;
mod footnote_continuation;
mod footnote_relayout;
mod fuzz;
mod heading_notes;
mod heading_templates;
mod headings;
mod hebrew_numbers;
mod height_spellings;
mod hiding;
mod hostile;
mod includes;
mod index;
mod inline_text;
mod insertion;
mod latex;
mod lists;
mod ltr;
mod manifests;
mod margins;
mod marks;
mod markup_semantics;
mod model;
mod nesting;
mod note_insertion;
mod note_layout;
mod note_oracle;
mod notes_acceptance;
mod nothing_is_truncated;
mod one_want;
mod overflow_moves;
mod overrides;
mod packages;
mod page_count;
mod page_geometry;
mod page_setup_asks;
mod pagesvg;
mod pagetext;
mod paper_table;
mod parallel;
mod parallel_streams;
mod parse_fuzz;
mod pdf_document;
mod placements;
mod print_export;
mod product_words;
mod references;
mod region_matrix;
mod region_settings;
mod registries;
mod registry_wire;
mod renumbering;
mod reply;
mod review;
mod robust_brackets_scale;
mod robust_build_long;
mod robust_format_nesting;
mod robust_format_scale;
mod robust_heading_scale;
mod robust_linked_scale;
mod robust_noteflow_scale;
mod scan_diff_fuzz;
mod scan_incremental;
mod scan_oracle;
mod scan_service;
mod settings_keys;
mod settings_live;
mod side_placement;
mod smart_navigation;
mod spell;
mod spell_en;
mod stacked_streams;
mod starter;
mod stream_content;
mod stress_sitting;
mod structure;
mod svg_output;
mod templates;
mod test_lists;
mod tex_escaping;
mod tex_hunt;
mod vendored_layout;
mod vilna_wrap;
mod whitespace;
