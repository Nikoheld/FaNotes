//! Times `beam_decode` on synthetic line posteriors with the shipped German model.
//!
//! `cargo run --release -p fanotes-recog --example bench_decode [runs]`
//!
//! Prints the median wall time and a hash of the decoded readings, so a refactor can prove it
//! changed only the speed.
use std::collections::HashSet;
use std::time::Instant;

use fanotes_recog::{beam_decode, BeamOptions, CharLm, Lexicon};

struct Listed(HashSet<String>);
impl Lexicon for Listed {
    fn contains(&self, word: &str) -> bool {
        self.0.contains(word)
    }
}

/// CPU time of this thread in ms (Linux); wall time on a loaded shared machine is too noisy.
fn cpu_ms() -> f64 {
    std::fs::read_to_string("/proc/thread-self/schedstat")
        .ok()
        .and_then(|text| text.split_whitespace().next()?.parse::<f64>().ok())
        .map_or(0.0, |ns| ns / 1e6)
}

fn main() {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fanotes/public");
    let lm =
        CharLm::parse(&std::fs::read(format!("{root}/ocr/fanotes-ink/de.fnlm")).unwrap()).unwrap();
    let words: HashSet<String> = std::fs::read_to_string(format!("{root}/spell/de.words"))
        .unwrap()
        .lines()
        .map(|word| word.to_lowercase())
        .collect();
    let lexicon = Listed(words);
    let alphabet = lm.alphabet().to_vec();
    let classes = alphabet.len() + 1;
    let text = "Das wird nie enden, sagte der Lehrer und schloss das Heft. Die Olympischen Spiele \
                dauern lange. Am 31. Dezember 2023 war alles anders als gedacht.";
    let mut seed = 0x2545_f491_4f6c_dd1du64;
    let mut next = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed >> 11) as f32 / (1u64 << 53) as f32
    };
    let mut logits = Vec::new();
    for ch in text.chars() {
        let class = alphabet.iter().position(|&a| a == ch).map_or(0, |i| i + 1);
        for repeat in 0..3 {
            let target = if repeat == 2 { 0 } else { class };
            for c in 0..classes {
                let noise = next() * 3.0;
                let rival = if c == (class + 1) % classes { 2.5 } else { 0.0 };
                logits.push(noise + rival + if c == target { 6.0 } else { 0.0 });
            }
        }
    }
    let options = BeamOptions::default();
    let runs: usize = std::env::args()
        .nth(1)
        .and_then(|v| v.parse().ok())
        .unwrap_or(30);
    let mut times = Vec::new();
    let mut cpus = Vec::new();
    let mut hash = 0u64;
    for _ in 0..runs {
        let start = Instant::now();
        let cpu = cpu_ms();
        let decoded = beam_decode(
            &logits,
            classes,
            &alphabet,
            Some(&lm),
            &lexicon,
            Some(&lexicon),
            &options,
        )
        .unwrap();
        times.push(start.elapsed().as_secs_f64() * 1000.0);
        cpus.push(cpu_ms() - cpu);
        let mut h = 0xcbf2_9ce4_8422_2325u64;
        for byte in format!("{decoded:?}").bytes() {
            h = (h ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3);
        }
        hash = h;
    }
    times.sort_by(f64::total_cmp);
    cpus.sort_by(f64::total_cmp);
    println!(
        "frames={} wall median={:.2}ms min={:.2}ms; cpu median={:.2}ms hash={hash:016x}",
        logits.len() / classes,
        times[times.len() / 2],
        times[0],
        cpus[cpus.len() / 2]
    );
}
