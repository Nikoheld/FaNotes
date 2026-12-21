//! Groups the pen strokes of a page into text lines for the ink recognizer.
//!
//! 1. Strokes that overlap each other (pieces of one letter or one joined word) are merged into
//!    blobs, which gives a text size that does not shrink when a writer lifts the pen often.
//! 2. Text lines are *tracked* left to right: each body blob joins the line whose local centre
//!    (from its last few blobs) is closest, so a baseline that rises or falls across the page, or
//!    words written slightly above or below their neighbours, stay one line. A blob that fits no
//!    line starts a new one. Stroke order does not matter.
//! 3. Small marks (dots, umlaut dots, accents, commas, crossbars) are attached afterwards to the
//!    nearest line next to them, wherever they were written in time.
//! 4. A wide horizontal gap splits a line into separate segments (two columns, a margin note).

use serde::Serialize;

#[derive(Debug, Clone, Copy)]
struct Item {
    index: usize,
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    /// First and last point (pen-down and pen-up).
    ends: [(f64, f64); 2],
}

impl Item {
    fn height(&self) -> f64 {
        self.max_y - self.min_y
    }
    fn center_y(&self) -> f64 {
        (self.min_y + self.max_y) / 2.0
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InkLine {
    /// Indexes into the input strokes, in input order.
    pub strokes: Vec<usize>,
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
    /// Median body height of this line's strokes.
    pub body_height: f64,
}

fn median(values: &mut [f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    values.sort_by(f64::total_cmp);
    values[values.len() / 2]
}

/// Typical text size from the taller items, so a page full of dots and crossbars does not shrink it.
fn text_unit(items: &[Item]) -> f64 {
    let mut heights: Vec<f64> = items.iter().map(Item::height).collect();
    heights.sort_by(f64::total_cmp);
    let p75 = heights[(heights.len() * 3) / 4];
    let mut bodies: Vec<f64> = heights
        .iter()
        .copied()
        .filter(|&height| height >= p75 * 0.4)
        .collect();
    median(&mut bodies).max(2.0)
}

fn find(parent: &mut [usize], mut node: usize) -> usize {
    while parent[node] != node {
        parent[node] = parent[parent[node]];
        node = parent[node];
    }
    node
}

/// Merges strokes that overlap (pieces of one letter, a joined word) into blobs. Two strokes merge
/// when their boxes overlap horizontally and share at least half of the smaller one's height, so a
/// dot above a letter or a descender reaching into the next line does not merge, or when one
/// starts where the other ended (a path written in pieces). Very tall strokes
/// (brackets, arrows, dividers) stay on their own.
fn blobs(items: &[Item], unit: f64) -> Vec<Vec<usize>> {
    let pad = unit * 0.1;
    let mut parent: Vec<usize> = (0..items.len()).collect();
    let mut order: Vec<usize> = (0..items.len()).collect();
    order.sort_by(|&a, &b| items[a].min_x.total_cmp(&items[b].min_x));
    for (position, &a) in order.iter().enumerate() {
        let first = items[a];
        if first.height() > unit * 2.5 {
            continue;
        }
        for &b in &order[position + 1..] {
            let second = items[b];
            if second.min_x > first.max_x + pad {
                break;
            }
            if second.height() > unit * 2.5 {
                continue;
            }
            let overlap = first.max_y.min(second.max_y) - first.min_y.max(second.min_y);
            let smaller = first.height().min(second.height());
            // Pieces of one pen path: one starts where the other ended.
            let touching = first.ends.iter().any(|a| {
                second
                    .ends
                    .iter()
                    .any(|b| (a.0 - b.0).hypot(a.1 - b.1) <= pad * 1.5)
            });
            if touching || (smaller > unit * 0.2 && overlap >= smaller * 0.5) {
                let (ra, rb) = (find(&mut parent, a), find(&mut parent, b));
                if ra != rb {
                    parent[ra] = rb;
                }
            }
        }
    }
    let mut groups: std::collections::BTreeMap<usize, Vec<usize>> =
        std::collections::BTreeMap::new();
    for node in 0..items.len() {
        let root = find(&mut parent, node);
        groups.entry(root).or_default().push(node);
    }
    groups.into_values().collect()
}

fn item_x(item: &Item) -> f64 {
    (item.min_x + item.max_x) / 2.0
}

fn bounds(items: &[Item], members: &[usize]) -> Item {
    let mut out = Item {
        index: members[0],
        min_x: f64::INFINITY,
        min_y: f64::INFINITY,
        max_x: f64::NEG_INFINITY,
        max_y: f64::NEG_INFINITY,
        ends: items[members[0]].ends,
    };
    for &member in members {
        let item = items[member];
        out.min_x = out.min_x.min(item.min_x);
        out.min_y = out.min_y.min(item.min_y);
        out.max_x = out.max_x.max(item.max_x);
        out.max_y = out.max_y.max(item.max_y);
    }
    out
}

struct Track {
    /// Blob indexes.
    blobs: Vec<usize>,
    right: f64,
    /// `(x, centre y)` of the most recent body blobs, newest last.
    recent: Vec<(f64, f64)>,
}

impl Track {
    /// Distance of a blob centre `(x, y)` from where this line is expected: the closer of the
    /// recent level (words written a little above or below their neighbours) and the recent slope
    /// extrapolated to `x` (a line that keeps rising or falling).
    fn distance(&self, x: f64, y: f64) -> f64 {
        let tail = &self.recent[self.recent.len().saturating_sub(5)..];
        let mut levels: Vec<f64> = tail.iter().map(|p| p.1).collect();
        let level = median(&mut levels);
        let flat = (y - level).abs();
        if tail.len() < 2 {
            return flat;
        }
        let count = tail.len() as f64;
        let mean_x = tail.iter().map(|p| p.0).sum::<f64>() / count;
        let mean_y = tail.iter().map(|p| p.1).sum::<f64>() / count;
        let (mut numerator, mut denominator) = (0.0, 0.0);
        for &(px, py) in tail {
            numerator += (px - mean_x) * (py - mean_y);
            denominator += (px - mean_x) * (px - mean_x);
        }
        let slope = if denominator > 1e-9 {
            (numerator / denominator).clamp(-0.35, 0.35)
        } else {
            0.0
        };
        flat.min((y - (mean_y + slope * (x - mean_x))).abs())
    }
}

/// Merges tracks that run side by side through the same row: where they overlap horizontally, the
/// ink of both covers mostly the same heights. This happens when the pieces of one line have very
/// different centres (ascender strokes and x-height strokes written separately); two real lines
/// never share most of their height.
fn merge_parallel_tracks(tracks: &mut Vec<Track>, blob_items: &[Item]) {
    let span = |track: &Track| {
        let left = track
            .blobs
            .iter()
            .map(|&blob| blob_items[blob].min_x)
            .fold(f64::INFINITY, f64::min);
        (left, track.right)
    };
    let local = |track: &Track, lo: f64, hi: f64| {
        let mut range: Option<(f64, f64)> = None;
        for &blob in &track.blobs {
            let item = blob_items[blob];
            if item.max_x < lo || item.min_x > hi {
                continue;
            }
            range = Some(range.map_or((item.min_y, item.max_y), |(top, bottom)| {
                (top.min(item.min_y), bottom.max(item.max_y))
            }));
        }
        range
    };
    loop {
        let mut pair = None;
        'search: for first in 0..tracks.len() {
            for second in first + 1..tracks.len() {
                let (a_left, a_right) = span(&tracks[first]);
                let (b_left, b_right) = span(&tracks[second]);
                let (lo, hi) = (a_left.max(b_left), a_right.min(b_right));
                if hi <= lo {
                    continue;
                }
                let (Some(a), Some(b)) = (
                    local(&tracks[first], lo, hi),
                    local(&tracks[second], lo, hi),
                ) else {
                    continue;
                };
                let overlap = a.1.min(b.1) - a.0.max(b.0);
                let smaller = (a.1 - a.0).min(b.1 - b.0);
                if smaller > 0.0 && overlap >= smaller * 0.5 {
                    pair = Some((first, second));
                    break 'search;
                }
            }
        }
        let Some((first, second)) = pair else { break };
        let merged = tracks.remove(second);
        let target = &mut tracks[first];
        target.blobs.extend(merged.blobs);
        target.right = target.right.max(merged.right);
        target.recent.extend(merged.recent);
        target.recent.sort_by(|a, b| a.0.total_cmp(&b.0));
    }
}

fn boxes_of(track: &Track, blob_items: &[Item]) -> Vec<Item> {
    track.blobs.iter().map(|&blob| blob_items[blob]).collect()
}

/// How far a mark is from a line's ink: vertical distance to the nearest body box (less above it,
/// where dots and accents float), plus a little of the horizontal distance.
fn attach_cost(mark: &Item, boxes: &[Item]) -> f64 {
    let center = mark.center_y();
    boxes
        .iter()
        .map(|neighbour| {
            let horizontal = (neighbour.min_x - mark.max_x)
                .max(mark.min_x - neighbour.max_x)
                .max(0.0);
            let vertical = if center < neighbour.min_y {
                (neighbour.min_y - center) * 0.8
            } else if center > neighbour.max_y {
                center - neighbour.max_y
            } else {
                0.0
            };
            vertical + horizontal * 0.3
        })
        .fold(f64::INFINITY, f64::min)
}

/// `strokes` are page-space polylines in writing order. Returns lines top to bottom, segments of
/// one row left to right.
pub fn group_ink_lines(strokes: &[Vec<(f64, f64)>]) -> Vec<InkLine> {
    let items: Vec<Item> = strokes
        .iter()
        .enumerate()
        .filter_map(|(index, stroke)| {
            let mut item = Item {
                index,
                min_x: f64::INFINITY,
                min_y: f64::INFINITY,
                max_x: f64::NEG_INFINITY,
                max_y: f64::NEG_INFINITY,
                ends: [*stroke.first()?, *stroke.last()?],
            };
            for &(x, y) in stroke {
                if !x.is_finite() || !y.is_finite() {
                    return None;
                }
                item.min_x = item.min_x.min(x);
                item.min_y = item.min_y.min(y);
                item.max_x = item.max_x.max(x);
                item.max_y = item.max_y.max(y);
            }
            (!stroke.is_empty()).then_some(item)
        })
        .collect();
    if items.is_empty() {
        return Vec::new();
    }
    let stroke_unit = text_unit(&items);
    let groups = blobs(&items, stroke_unit);
    let blob_items: Vec<Item> = groups
        .iter()
        .map(|members| bounds(&items, members))
        .collect();
    // Blob heights include ascenders and descenders of joined words: keep the stroke estimate
    // when it is larger (separately written print letters).
    let unit = text_unit(&blob_items).max(stroke_unit * 0.8);

    // Body blobs, tracked left to right.
    let mut bodies: Vec<usize> = (0..blob_items.len())
        .filter(|&blob| blob_items[blob].height() >= unit * 0.4)
        .collect();
    bodies.sort_by(|&a, &b| blob_items[a].min_x.total_cmp(&blob_items[b].min_x));
    let mut tracks: Vec<Track> = Vec::new();
    let tolerance = unit * 0.7;
    for &blob in &bodies {
        let item = blob_items[blob];
        let center = item.center_y();
        let best = tracks
            .iter()
            .enumerate()
            .filter(|(_, track)| item.min_x - track.right < unit * 8.0)
            .map(|(index, track)| (index, track.distance(item_x(&item), center)))
            .filter(|&(_, distance)| distance <= tolerance)
            .min_by(|a, b| a.1.total_cmp(&b.1));
        match best {
            Some((index, _)) => {
                let track = &mut tracks[index];
                track.blobs.push(blob);
                track.right = track.right.max(item.max_x);
                // A tall blob (a capital, a word with ascenders and descenders) still moves the
                // centre, but a very tall one (a bracket) does not.
                if item.height() <= unit * 2.5 {
                    track.recent.push((item_x(&item), center));
                }
            }
            None => tracks.push(Track {
                blobs: vec![blob],
                right: item.max_x,
                recent: vec![(item_x(&item), center)],
            }),
        }
    }
    merge_parallel_tracks(&mut tracks, &blob_items);
    if tracks.is_empty() {
        // Only marks: one line per vertical cluster of them.
        let mut order: Vec<usize> = (0..blob_items.len()).collect();
        order.sort_by(|&a, &b| {
            blob_items[a]
                .center_y()
                .total_cmp(&blob_items[b].center_y())
        });
        let mut bottom = f64::NEG_INFINITY;
        for blob in order {
            let item = blob_items[blob];
            if tracks.is_empty() || item.min_y > bottom + unit * 0.6 {
                tracks.push(Track {
                    blobs: Vec::new(),
                    right: item.max_x,
                    recent: vec![(item_x(&item), item.center_y())],
                });
                bottom = item.max_y;
            }
            bottom = bottom.max(item.max_y);
            tracks.last_mut().unwrap().blobs.push(blob);
        }
    } else {
        // Short fragments of a line (a raised exponent, a word written well above its neighbours,
        // pieces of traced or often-lifted ink) can start a track of their own. A short track
        // that sits next to a long one joins it, like a mark.
        let extent = |track: &Track| {
            let left = track
                .blobs
                .iter()
                .map(|&blob| blob_items[blob].min_x)
                .fold(f64::INFINITY, f64::min);
            track.right - left
        };
        // A track is also short beside a much larger one it lies within horizontally (pieces
        // above or below a line); those join only when they are very close to it.
        let spans: Vec<(f64, f64, usize)> = tracks
            .iter()
            .map(|track| (track.right - extent(track), track.right, track.blobs.len()))
            .collect();
        let inside_larger = |index: usize| {
            let (left, right, count) = spans[index];
            spans
                .iter()
                .enumerate()
                .any(|(other, &(o_left, o_right, o_count))| {
                    other != index
                        && o_count >= count * 4
                        && right.min(o_right) - left.max(o_left) >= (right - left) * 0.5
                })
        };
        let mut limits = Vec::new();
        let mut keep_major = Vec::new();
        for (index, track) in tracks.iter().enumerate() {
            let short = track.blobs.len() < 3 && extent(track) < unit * 2.5;
            let contained = inside_larger(index);
            keep_major.push(!short && !contained);
            limits.push(if short { unit * 0.9 } else { unit * 0.5 });
        }
        let mut major = Vec::new();
        let mut minor = Vec::new();
        for ((track, is_major), limit) in tracks.into_iter().zip(keep_major).zip(limits) {
            if is_major {
                major.push(track);
            } else {
                minor.push((track, limit));
            }
        }
        if major.is_empty() {
            major = minor.into_iter().map(|(track, _)| track).collect();
        } else {
            let major_boxes: Vec<Vec<Item>> = major
                .iter()
                .map(|track| boxes_of(track, &blob_items))
                .collect();
            let mut kept = Vec::new();
            for (track, limit) in minor {
                let best = major_boxes
                    .iter()
                    .enumerate()
                    .map(|(index, boxes)| {
                        let cost = track
                            .blobs
                            .iter()
                            .map(|&blob| attach_cost(&blob_items[blob], boxes))
                            .fold(f64::INFINITY, f64::min);
                        (index, cost)
                    })
                    .min_by(|a, b| a.1.total_cmp(&b.1));
                match best {
                    Some((index, cost)) if cost <= limit => major[index].blobs.extend(track.blobs),
                    _ => kept.push(track),
                }
            }
            major.extend(kept);
        }
        tracks = major;
        // Marks join the line whose ink next to them is vertically closest.
        let is_body: std::collections::HashSet<usize> = bodies.iter().copied().collect();
        let track_boxes: Vec<Vec<Item>> = tracks
            .iter()
            .map(|track| boxes_of(track, &blob_items))
            .collect();
        for (blob, mark) in blob_items.iter().enumerate() {
            if is_body.contains(&blob) {
                continue;
            }
            let best = track_boxes
                .iter()
                .enumerate()
                .map(|(index, boxes)| (index, attach_cost(mark, boxes)))
                .min_by(|a, b| a.1.total_cmp(&b.1));
            // A mark far from every line's ink is not a diacritic or exponent of any of them:
            // joining would stretch the line box and shrink its rendered image. Keep it apart.
            match best {
                Some((index, cost)) if cost <= unit * 1.5 => tracks[index].blobs.push(blob),
                _ => tracks.push(Track {
                    blobs: vec![blob],
                    right: mark.max_x,
                    recent: vec![(item_x(mark), mark.center_y())],
                }),
            }
        }
    }

    let mut lines: Vec<InkLine> = tracks
        .into_iter()
        .filter(|track| !track.blobs.is_empty())
        .flat_map(|track| {
            let row: Vec<Item> = track
                .blobs
                .iter()
                .flat_map(|&blob| groups[blob].iter().map(|&member| items[member]))
                .collect();
            split_row(row, unit)
        })
        .collect();
    in_rows(&mut lines);
    lines
}

/// Orders lines top to bottom and the segments of one row left to right. Rows are formed first:
/// "about the same height" is no order to sort by (a can be level with b and b with c, but not a
/// with c), and the standard library panics on such a comparison.
fn in_rows(lines: &mut [InkLine]) {
    let center = |line: &InkLine| (line.min_y + line.max_y) / 2.0;
    lines.sort_by(|a, b| center(a).total_cmp(&center(b)));
    let mut start = 0;
    for end in 1..=lines.len() {
        let same_row = end < lines.len() && {
            let (first, next) = (&lines[start], &lines[end]);
            center(next) - center(first) < first.body_height.min(next.body_height) * 0.5
        };
        if !same_row {
            lines[start..end].sort_by(|a, b| a.min_x.total_cmp(&b.min_x));
            start = end;
        }
    }
}

/// Splits one vertical cluster into left-to-right segments wherever a horizontal gap is wider
/// than several text sizes (columns, a detached margin note).
fn split_row(mut row: Vec<Item>, unit: f64) -> Vec<InkLine> {
    // Text size for the gap test: the median stroke, or half the row's ink height when the row is
    // written in many small pieces (whose median says little about the size of the letters).
    let body = {
        let mut body_heights: Vec<f64> = row.iter().map(Item::height).collect();
        body_heights.sort_by(f64::total_cmp);
        let top = row
            .iter()
            .map(|item| item.min_y)
            .fold(f64::INFINITY, f64::min);
        let bottom = row
            .iter()
            .map(|item| item.max_y)
            .fold(f64::NEG_INFINITY, f64::max);
        body_heights[body_heights.len() / 2]
            .max(unit)
            .max((bottom - top) * 0.5)
    };
    row.sort_by(|a, b| a.min_x.total_cmp(&b.min_x));
    let mut groups: Vec<Vec<Item>> = Vec::new();
    let mut right = f64::NEG_INFINITY;
    for item in row {
        if groups.is_empty() || item.min_x - right > body * 4.5 {
            groups.push(Vec::new());
            right = item.max_x;
        }
        right = right.max(item.max_x);
        groups.last_mut().unwrap().push(item);
    }
    groups
        .into_iter()
        .map(|group| {
            let mut strokes: Vec<usize> = group.iter().map(|item| item.index).collect();
            strokes.sort_unstable();
            InkLine {
                strokes,
                min_x: group
                    .iter()
                    .map(|item| item.min_x)
                    .fold(f64::INFINITY, f64::min),
                min_y: group
                    .iter()
                    .map(|item| item.min_y)
                    .fold(f64::INFINITY, f64::min),
                max_x: group
                    .iter()
                    .map(|item| item.max_x)
                    .fold(f64::NEG_INFINITY, f64::max),
                max_y: group
                    .iter()
                    .map(|item| item.max_y)
                    .fold(f64::NEG_INFINITY, f64::max),
                body_height: body,
            }
        })
        .collect()
}
