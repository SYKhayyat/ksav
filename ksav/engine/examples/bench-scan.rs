//! What one whole-document scan costs in the engine, at the sizes
//! `tools/bench-structure.mjs` measures the TypeScript scanner at (#238 option
//! 2, step 0): whether a synchronous wasm call per keystroke would fit.
//!
//! ```sh
//! node -e 'import("./tools/seferfixture.mjs").then(m => process.stdout.write(m.sefer(810)))' > /tmp/sefer.ksav   # in ksav/app
//! cargo run --release --example bench-scan -- /tmp/sefer.ksav
//! ```
//!
//! Run it on a quiet machine: the numbers are the gate's ceiling.

use std::time::Instant;

fn main() {
    let path = std::env::args()
        .nth(1)
        .expect("usage: bench-scan <document>");
    let text = std::fs::read_to_string(&path).expect("readable document");
    let request = serde_json::json!({ "text": text }).to_string();
    for _ in 0..3 {
        std::hint::black_box(ksav_engine::scan::scan_request(&request));
    }
    let runs = 20;
    let mut times: Vec<f64> = (0..runs)
        .map(|_| {
            let start = Instant::now();
            std::hint::black_box(ksav_engine::scan::scan_request(&request));
            start.elapsed().as_secs_f64() * 1000.0
        })
        .collect();
    times.sort_by(f64::total_cmp);
    println!(
        "{:>5} KB  median {:.2} ms  min {:.2} ms  max {:.2} ms",
        text.len() / 1024,
        times[runs / 2],
        times[0],
        times[runs - 1],
    );
}
