//! Pins `fuse_recognition_model` on synthetic entries (the digest was recorded before the
//! refactor of `fusion.rs`) and checks that malformed payloads cannot abort the module.

use fanotes_recog::{fuse_recognition_model, FusionEntry};
use serde_json::{json, Value};

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 40) as f32) / ((1u64 << 24) as f32)
    }

    fn vector(&mut self, length: usize) -> Vec<u32> {
        (0..length).map(|_| self.next().to_bits()).collect()
    }
}

fn entry(rng: &mut Rng, label: usize, index: usize, session: usize) -> Value {
    json!({
        "sampleId": format!("s{index}"),
        "sessionId": format!("session{session}"),
        "labelId": format!("label{label}"),
        "raster": rng.vector(24 * 24),
        "projectionX": rng.vector(24),
        "projectionY": rng.vector(24),
        "hog": rng.vector(64),
        "shape": rng.vector(8),
        "holes": f64::from(rng.next() * 3.0),
        "strokeCount": 1 + (index % 3) as i32,
        "physicalAspect": f64::from(0.5 + rng.next()),
        "geometry": {
            "directions": rng.vector(16),
            "normalizedLength": f64::from(rng.next()),
            "closedness": f64::from(rng.next()),
            "cornerness": f64::from(rng.next()),
            "trajectory": [rng.vector(32), rng.vector(24)],
        },
        "standard": index.is_multiple_of(4),
        "trust": ([1.0, 0.9, 0.5, 0.3])[index % 4],
        "createdAt": 1_700_000_000_000.0 + (index as f64) * 90_000.0,
    })
}

fn raw_entries(count: usize) -> Vec<Value> {
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    (0..count)
        .map(|index| entry(&mut rng, index % 5, index, index % 3))
        .collect()
}

fn parse(values: Vec<Value>) -> Vec<FusionEntry> {
    serde_json::from_value(Value::Array(values)).unwrap()
}

fn digest(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325u64, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    })
}

#[test]
fn the_fused_model_is_unchanged() {
    let fused = fuse_recognition_model(&parse(raw_entries(40)));
    let text = serde_json::to_string(&fused).unwrap();
    assert_eq!(digest(&text), EXPECTED, "{}", &text[..text.len().min(200)]);
}

#[test]
fn truncated_vectors_and_extreme_stroke_counts_do_not_panic() {
    let mut input = raw_entries(12);
    input[1]["raster"] = json!([1, 2, 3]);
    input[2]["projectionX"] = json!([]);
    input[3]["projectionY"] = json!([5, 6]);
    input[4]["hog"] = json!([]);
    input[5]["geometry"]["directions"] = json!([]);
    input[6]["geometry"]["trajectory"] = json!([[], [1, 2, 3]]);
    input[7]["strokeCount"] = json!(i32::MAX);
    input[8]["strokeCount"] = json!(i32::MIN);
    input[9]["raster"] = json!([]);
    let fused = fuse_recognition_model(&parse(input));
    assert!(!serde_json::to_string(&fused).unwrap().is_empty());
}

const EXPECTED: u64 = 16_006_110_903_083_553_883;
