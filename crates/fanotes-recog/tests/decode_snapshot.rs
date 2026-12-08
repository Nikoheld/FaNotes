//! Pins the whole decoder (beam search plus every post-filter rule) on synthetic line posteriors.
//!
//! The golden files cover a few real lines; the rules in `beam.rs` have many margins and an
//! order, so a refactor needs a wider net. This decodes 80 noisy renderings of 20 German and
//! English sentences with the shipped language models and dictionaries, and compares a digest of
//! every decoded line (text, confidence, readings, per-character spans and alternatives) with
//! the one recorded before the decoder was restructured. A deliberate decoder change updates
//! `EXPECTED` and says why in its commit message.
use std::collections::HashSet;
use std::fmt::Write as _;
use std::path::PathBuf;

use fanotes_recog::{beam_decode, BeamOptions, CharLm, Lexicon};

struct Words(HashSet<String>);

impl Lexicon for Words {
    fn contains(&self, word: &str) -> bool {
        self.0.contains(word)
    }
}

const EXPECTED: u64 = 0xe438_0366_ad5e_cc88;

const GERMAN: [&str; 12] = [
    "Das wird nie enden, sagte der Lehrer.",
    "Ich finde keine Worte, aber ich versuche es.",
    "Am 31. Dezember 2023 war alles anders.",
    "Die Olympischen Spiele dauern lange.",
    "Er zahlte über 11,7 Millionen Euro.",
    "Grosse Straße, kleine Häuser, wenig Platz.",
    "Das Passwort ist \"Muiriel\".",
    "Wir müssen jeder selbst lernen.",
    "Kaninchen sind schnelle Tiere!",
    "Natur und Denkmalschutz gehören zusammen.",
    "Schlafen gehen ist gesund; Lesen auch.",
    "Der Zug fährt um 7.45 Uhr ab.",
];
const ENGLISH: [&str; 8] = [
    "Six piqued gymnasts jump over the wall.",
    "The quick brown fox, said Guy's friend.",
    "Rig-Veda\". Wadjih;",
    "PECK SNIFF long-lost",
    "Jack daws love my big sphinx of quartz.",
    "My! What a day, Muiriel!",
    "By Trevor Williams. A move",
    "They astounded Mirabeau, again.",
];

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fanotes/public")
}

fn digest(bytes: &[u8], mut hash: u64) -> u64 {
    for &byte in bytes {
        hash = (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

fn run(language: &str, sentences: &[&str], hash: &mut u64) -> usize {
    let lm = CharLm::parse(
        &std::fs::read(root().join(format!("ocr/fanotes-ink/{language}.fnlm"))).unwrap(),
    )
    .unwrap();
    let words = Words(
        std::fs::read_to_string(root().join(format!("spell/{language}.words")))
            .unwrap()
            .lines()
            .map(str::to_lowercase)
            .collect(),
    );
    let alphabet = lm.alphabet().to_vec();
    let classes = alphabet.len() + 1;
    let mut seed = 0x2545_f491_4f6c_dd1d_u64 ^ language.len() as u64;
    let mut next = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed >> 11) as f32 / (1u64 << 53) as f32
    };
    let mut decoded_lines = 0;
    for (index, sentence) in sentences.iter().enumerate() {
        // Four noise levels per sentence: from clean to a pen that confuses neighbours.
        for level in 0..4 {
            let (noise, rival) = [(1.0, 1.0), (2.0, 2.0), (3.0, 3.0), (3.0, 4.5)][level];
            let mut logits = Vec::new();
            for character in sentence.chars() {
                let class = alphabet
                    .iter()
                    .position(|&known| known == character)
                    .map_or(0, |position| position + 1);
                for repeat in 0..3 {
                    let target = if repeat == 2 { 0 } else { class };
                    // A rival class: a different letter the pen half-drew.
                    let other = 1 + (class + level + index + repeat) % (classes - 1);
                    for candidate in 0..classes {
                        let mut value = next() * noise;
                        if candidate == target {
                            value += 6.0;
                        }
                        if candidate == other {
                            value += rival;
                        }
                        logits.push(value);
                    }
                }
            }
            let Some(decoded) = beam_decode(
                &logits,
                classes,
                &alphabet,
                Some(&lm),
                &words,
                Some(&words),
                &BeamOptions::default(),
            ) else {
                continue;
            };
            let mut text = String::new();
            let _ = write!(text, "{decoded:?}");
            *hash = digest(text.as_bytes(), *hash);
            decoded_lines += 1;
        }
    }
    decoded_lines
}

#[test]
fn the_decoder_output_is_pinned() {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    let lines = run("de", &GERMAN, &mut hash) + run("en", &ENGLISH, &mut hash);
    assert_eq!(lines, 80);
    println!("decoder digest {hash:#018x}");
    assert_eq!(hash, EXPECTED, "decoder output changed (digest above)");
}
