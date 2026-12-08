//! Times the tiled scene on a dense synthetic page.
//!
//! `cargo run --release -p fanotes-raster --example bench_scene [strokes]`
//!
//! Reports CPU time (the shared build machine makes wall time noisy) of `set_scene`, a cold
//! viewport paint (every tile rendered), a warm paint, and a paint after one stroke was
//! appended, plus a checksum of the pixels so a refactor can prove it changed only the speed.
use std::time::Instant;

use fanotes_raster::{to_rgba, InkPoint, InkStroke, Scene};
use tiny_skia::IntRect;

fn cpu_ms() -> f64 {
    std::fs::read_to_string("/proc/thread-self/schedstat")
        .ok()
        .and_then(|text| text.split_whitespace().next()?.parse::<f64>().ok())
        .map_or(0.0, |ns| ns / 1e6)
}

/// Cheap word-wise checksum, so hashing does not dominate the timed work.
fn checksum(bytes: &[u8]) -> u64 {
    bytes.chunks(8).fold(0u64, |h, chunk| {
        let mut word = [0u8; 8];
        word[..chunk.len()].copy_from_slice(chunk);
        (h ^ u64::from_le_bytes(word))
            .wrapping_mul(0x100_0000_01b3)
            .rotate_left(5)
    })
}

fn main() {
    let count: usize = std::env::args()
        .nth(1)
        .and_then(|v| v.parse().ok())
        .unwrap_or(20_000);
    let (width, height) = (1600.0, 24_000.0);
    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    let mut next = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed >> 11) as f64 / (1u64 << 53) as f64
    };
    let mut strokes = Vec::with_capacity(count + 1);
    for _ in 0..count {
        let (x, y) = (next() * (width - 80.0), next() * (height - 80.0));
        let (dx, dy) = (next() * 3.0 - 1.5, next() * 3.0 - 1.5);
        let points: Vec<InkPoint> = (0..30)
            .map(|i| {
                let t = f64::from(i);
                InkPoint {
                    x: (x + t * dx * 1.2 + (t * 0.7).sin() * 4.0) / width,
                    y: (y + t * dy * 1.2 + (t * 0.5).cos() * 4.0) / height,
                    pressure: 0.4 + 0.3 * (t * 0.2).sin().abs(),
                }
            })
            .collect();
        strokes.push(InkStroke::pen(points, 2.4, 0x202333));
    }
    // Long strokes (rules, underlines, long handwriting lines) cross many tiles; a tile paints
    // only a short piece of each.
    for _ in 0..count / 40 {
        let (x, y) = (next() * 200.0, next() * (height - 200.0));
        let points: Vec<InkPoint> = (0..400)
            .map(|i| {
                let t = f64::from(i);
                InkPoint {
                    x: (x + t * 3.6) / width,
                    y: (y + (t * 0.05).sin() * 20.0 + t * 0.3) / height,
                    pressure: 0.5,
                }
            })
            .collect();
        strokes.push(InkStroke::pen(points, 2.4, 0x202333));
    }
    let extra = InkStroke::pen(
        (0..20)
            .map(|i| InkPoint {
                x: (300.0 + f64::from(i) * 3.0) / width,
                y: (5000.0 + f64::from(i)) / height,
                pressure: 0.5,
            })
            .collect(),
        2.4,
        0xaa0000,
    );
    let mut scene = Scene::new();
    let sum = |bitmap: &tiny_skia::Pixmap| checksum(bitmap.data());
    let region = IntRect::from_xywh(0, 0, 1600, 1100).unwrap();
    let lap = |label: &str, work: &mut dyn FnMut() -> u64| {
        let (wall, cpu) = (Instant::now(), cpu_ms());
        let check = work();
        println!(
            "{label:<22} cpu {:8.2} ms  wall {:8.2} ms  check {check:016x}",
            cpu_ms() - cpu,
            wall.elapsed().as_secs_f64() * 1000.0
        );
    };
    lap("set_scene", &mut || {
        u64::from(scene.set_scene(width, height, 0.5, strokes.clone()))
    });
    let mut cold = Vec::new();
    for band in 0..4 {
        let origin = (0.0, f64::from(band) * 5000.0 + 2000.0);
        lap(&format!("cold paint band {band}"), &mut || {
            sum(&scene.paint(1.0, 1.0, origin, region).unwrap())
        });
        cold.push(origin);
    }
    lap("warm paint", &mut || {
        sum(&scene.paint(1.0, 1.0, cold[1], region).unwrap())
    });
    lap("warm paint x20", &mut || {
        (0..20).fold(0, |_, _| {
            sum(&scene.paint(1.0, 1.0, cold[1], region).unwrap())
        })
    });
    let warm = scene.paint(1.0, 1.0, cold[1], region).unwrap();
    lap("to_rgba x20", &mut || {
        (0..20).fold(0, |_, _| checksum(&to_rgba(&warm)))
    });
    lap("to_rgba x20 (no hash)", &mut || {
        (0..20).fold(0, |_, _| to_rgba(&warm).len() as u64)
    });
    strokes.push(extra);
    lap("set_scene (+1 stroke)", &mut || {
        u64::from(scene.set_scene(width, height, 0.5, strokes.clone()))
    });
    lap("paint after append", &mut || {
        sum(&scene.paint(1.0, 1.0, (0.0, 4500.0), region).unwrap())
    });
    lap("zoom 2 paint", &mut || {
        sum(&scene.paint(2.0, 1.0, (0.0, 9000.0), region).unwrap())
    });
    lap("exact paint (zoom 1.3)", &mut || {
        sum(&scene
            .paint(
                1.3,
                1.0,
                (0.0, 6000.0),
                IntRect::from_xywh(0, 0, 800, 600).unwrap(),
            )
            .unwrap())
    });
}
