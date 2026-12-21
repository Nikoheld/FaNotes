//! The model image must match the Python reference that renders the training data.

use fanotes_recog::{
    group_ink_lines, ink_image, ink_span_boxes, ink_transform, InkOptions, INK_FRAME_STRIDE,
    INK_HEIGHT,
};

fn decode_base64(text: &str) -> Vec<u8> {
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut lookup = [255u8; 256];
    for (index, &byte) in alphabet.iter().enumerate() {
        lookup[byte as usize] = index as u8;
    }
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let mut buffer = 0u32;
    let mut bits = 0;
    for byte in text.bytes() {
        if byte == b'=' {
            break;
        }
        buffer = (buffer << 6) | u32::from(lookup[byte as usize]);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
        }
    }
    out
}

fn strokes_of(value: &serde_json::Value) -> Vec<Vec<(f64, f64)>> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|stroke| {
            stroke
                .as_array()
                .unwrap()
                .iter()
                .map(|point| (point[0].as_f64().unwrap(), point[1].as_f64().unwrap()))
                .collect()
        })
        .collect()
}

#[test]
fn ink_image_matches_python_reference() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/ink-golden.json")).unwrap();
    assert_eq!(fixture["spec"], "fanotes-ink-line-v1");
    for case in fixture["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let strokes = strokes_of(&case["strokes"]);
        let options = InkOptions {
            ref_height: case["refHeight"].as_f64().unwrap(),
            ..InkOptions::default()
        };
        let image = ink_image(&strokes, &options).expect(name);
        assert_eq!(
            image.width,
            case["width"].as_u64().unwrap() as u32,
            "{name} width"
        );
        assert_eq!(image.height, INK_HEIGHT, "{name} height");
        let expected = decode_base64(case["ink"].as_str().unwrap());
        assert_eq!(expected.len(), image.values.len(), "{name} size");
        let mut worst = 0i32;
        for (value, &reference) in image.values.iter().zip(&expected) {
            let ours = ((1.0 - value) * 255.0).round() as i32;
            worst = worst.max((ours - i32::from(reference)).abs());
        }
        assert!(worst <= 1, "{name}: pixel difference {worst}");
    }
}

#[test]
fn empty_and_non_finite_strokes_render_nothing() {
    assert!(ink_image(&[], &InkOptions::default()).is_none());
    assert!(ink_image(&[vec![]], &InkOptions::default()).is_none());
    assert!(ink_image(&[vec![(f64::NAN, 1.0)]], &InkOptions::default()).is_none());
}

fn word(left: f64, top: f64, width: f64, height: f64) -> Vec<Vec<(f64, f64)>> {
    let steps = 24;
    let main = (0..=steps)
        .map(|step| {
            let t = step as f64 / steps as f64;
            (
                left + t * width,
                top + height * (0.5 + 0.45 * (t * 18.0).sin()),
            )
        })
        .collect();
    let dot = vec![(left + width * 0.4, top - height * 0.35)];
    vec![main, dot]
}

#[test]
fn line_grouping_keeps_rows_and_dots_together() {
    let mut strokes = Vec::new();
    let mut truth = Vec::new();
    for row in 0..4 {
        let top = 80.0 + row as f64 * 48.0;
        for column in 0..3 {
            // A gentle downward drift across the row, as on unruled paper.
            let left = 60.0 + column as f64 * 120.0;
            for stroke in word(left, top + column as f64 * 3.5, 90.0, 22.0) {
                strokes.push(stroke);
                truth.push(row);
            }
        }
    }
    let lines = group_ink_lines(&strokes);
    assert_eq!(lines.len(), 4, "{lines:?}");
    for (row, line) in lines.iter().enumerate() {
        assert!(
            line.strokes.iter().all(|&index| truth[index] == row),
            "row {row}: {:?}",
            line.strokes
        );
        assert_eq!(line.strokes.len(), 6);
    }
}

#[test]
fn a_span_without_ink_sits_between_its_neighbours() {
    let strokes = vec![
        vec![(0.0, 0.0), (0.0, 20.0), (12.0, 20.0)],
        vec![(90.0, 0.0), (90.0, 20.0), (102.0, 20.0)],
    ];
    let options = InkOptions::default();
    let (transform, _) = ink_transform(&strokes, &options).unwrap();
    let frame = |x: f64, y: f64| transform.apply(x, y).0 / f64::from(INK_FRAME_STRIDE);
    let left_end = frame(12.0, 20.0).ceil() as u32 + 1;
    let right_start = frame(90.0, 0.0).floor() as u32;
    assert!(right_start > left_end + 1, "the gap must cover a frame");
    let spans = [
        [0, left_end],
        [left_end, right_start],
        [right_start, right_start + 8],
    ];
    let boxes = ink_span_boxes(&strokes, &options, &spans);
    assert!(boxes.iter().all(|region| region[0].is_finite()));
    assert!(
        boxes[1][0] >= 12.0 && boxes[1][2] <= 90.0 && boxes[1][2] > boxes[1][0],
        "{:?}",
        boxes[1]
    );
    assert!(
        boxes[0][2] <= 12.0 + 1e-6,
        "left ink stays on the left letter: {:?}",
        boxes[0]
    );
    assert!(
        boxes[2][0] >= 90.0 - 1e-6,
        "right ink stays on the right letter: {:?}",
        boxes[2]
    );
}

#[test]
fn far_apart_blocks_on_one_row_are_separate_segments() {
    let mut strokes = word(40.0, 100.0, 80.0, 20.0);
    strokes.extend(word(700.0, 100.0, 80.0, 20.0));
    let lines = group_ink_lines(&strokes);
    assert_eq!(lines.len(), 2);
    assert!(lines[0].min_x < lines[1].min_x);
}

/// Strokes of one row, cut into short pieces (a writer who lifts the pen often, or traced ink).
fn fragmented(strokes: Vec<Vec<(f64, f64)>>) -> Vec<Vec<(f64, f64)>> {
    strokes
        .into_iter()
        .flat_map(|stroke| {
            if stroke.len() < 4 {
                return vec![stroke];
            }
            // Consecutive pieces share their joint point, as a traced or often-lifted pen path does.
            (0..stroke.len() - 1)
                .step_by(3)
                .map(|start| stroke[start..(start + 4).min(stroke.len())].to_vec())
                .collect::<Vec<_>>()
        })
        .collect()
}

#[test]
fn a_strongly_drifting_baseline_stays_one_line_per_row() {
    // Three rows that each rise by almost a full line height from left to right.
    let mut strokes = Vec::new();
    let mut truth = Vec::new();
    for row in 0..3 {
        for column in 0..6 {
            let top = 100.0 + row as f64 * 60.0 - column as f64 * 7.0;
            for stroke in word(40.0 + column as f64 * 100.0, top, 80.0, 22.0) {
                strokes.push(stroke);
                truth.push(row);
            }
        }
    }
    let lines = group_ink_lines(&strokes);
    assert_eq!(lines.len(), 3, "{lines:?}");
    for (row, line) in lines.iter().enumerate() {
        assert!(
            line.strokes.iter().all(|&index| truth[index] == row),
            "row {row}"
        );
    }
}

#[test]
fn words_written_slightly_off_the_line_and_many_pen_lifts_stay_one_line() {
    let mut strokes = Vec::new();
    for column in 0..7 {
        let offset = if column % 2 == 0 { 0.0 } else { 9.0 };
        strokes.extend(fragmented(word(
            40.0 + column as f64 * 95.0,
            100.0 + offset,
            75.0,
            24.0,
        )));
    }
    let lines = group_ink_lines(&strokes);
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert_eq!(lines[0].strokes.len(), strokes.len());
}

#[test]
fn dots_written_last_join_their_own_line() {
    let mut bodies = Vec::new();
    let mut dots = Vec::new();
    for row in 0..2 {
        for column in 0..3 {
            let mut parts = word(
                60.0 + column as f64 * 120.0,
                80.0 + row as f64 * 50.0,
                90.0,
                22.0,
            );
            dots.push((parts.pop().unwrap(), row));
            bodies.push((parts.pop().unwrap(), row));
        }
    }
    // All bodies first, then every dot: the order a writer adds i-dots and umlauts after a page.
    let all: Vec<(Vec<(f64, f64)>, usize)> = bodies.into_iter().chain(dots).collect();
    let strokes: Vec<Vec<(f64, f64)>> = all.iter().map(|(stroke, _)| stroke.clone()).collect();
    let lines = group_ink_lines(&strokes);
    assert_eq!(lines.len(), 2, "{lines:?}");
    for (row, line) in lines.iter().enumerate() {
        assert_eq!(line.strokes.len(), 6);
        assert!(line.strokes.iter().all(|&index| all[index].1 == row));
    }
}

#[test]
fn a_short_heading_above_a_long_line_stays_its_own_line() {
    let mut strokes = word(200.0, 40.0, 80.0, 22.0);
    let heading = strokes.len();
    for column in 0..8 {
        strokes.extend(word(40.0 + column as f64 * 100.0, 90.0, 85.0, 22.0));
    }
    let lines = group_ink_lines(&strokes);
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert_eq!(lines[0].strokes, (0..heading).collect::<Vec<_>>());
}

fn text_line(top: f64) -> Vec<Vec<(f64, f64)>> {
    let mut strokes = Vec::new();
    for column in 0..4 {
        strokes.extend(word(40.0 + column as f64 * 100.0, top, 80.0, 30.0));
    }
    strokes
}

#[test]
fn a_far_dot_does_not_stretch_the_line() {
    let mut strokes = text_line(100.0);
    strokes.push(vec![(200.0, 530.0), (201.0, 531.0)]);
    let lines = group_ink_lines(&strokes);
    let text = lines.iter().find(|line| line.strokes.len() > 1).unwrap();
    assert!(text.max_y < 200.0, "{lines:?}");
    assert!(!text.strokes.contains(&(strokes.len() - 1)));
}

#[test]
fn a_far_short_stroke_does_not_stretch_the_line() {
    let mut strokes = text_line(100.0);
    strokes.push(vec![(150.0, 600.0), (175.0, 601.0), (200.0, 600.0)]);
    let lines = group_ink_lines(&strokes);
    let text = lines.iter().find(|line| line.strokes.len() > 1).unwrap();
    assert!(text.max_y < 200.0, "{lines:?}");
}

#[test]
fn a_mark_just_above_or_below_the_line_still_joins_it() {
    let mut strokes = text_line(100.0);
    // An exponent-like dot above and a descender-like tick below, both within a text height.
    strokes.push(vec![(150.0, 82.0), (151.0, 83.0)]);
    strokes.push(vec![(250.0, 150.0), (251.0, 151.0)]);
    let lines = group_ink_lines(&strokes);
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert_eq!(lines[0].strokes.len(), strokes.len());
}

/// A page full of dots (a dotted pattern, a shaded area) has many pieces at almost the same height.
#[test]
fn many_dots_group_without_a_panic() {
    let mut seed = 7_u32;
    let mut next = || {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        f64::from(seed >> 8) / f64::from(1_u32 << 24)
    };
    for count in [60, 500, 1_500] {
        let strokes: Vec<Vec<(f64, f64)>> = (0..count)
            .map(|_| {
                let (x, y, size) = (next() * 1_200.0, next() * 1_700.0, next() * 4.0);
                vec![(x, y), (x + size, y + size * next())]
            })
            .collect();
        let mut seen: Vec<usize> = group_ink_lines(&strokes)
            .into_iter()
            .flat_map(|line| line.strokes)
            .collect();
        seen.sort_unstable();
        assert_eq!(seen, (0..count).collect::<Vec<_>>());
    }
}
