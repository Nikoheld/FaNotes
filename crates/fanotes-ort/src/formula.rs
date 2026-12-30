//! Formula reading with an encoder and a decoder (pix2text-mfr): one 384 × 384 picture of a row in, the ids of its
//! LaTeX tokens out. Greedy, without a cache of earlier steps: a row of notes has a few dozen tokens.

use ort::{session::Session, value::TensorRef};

use crate::{session::build_session, Error, Prediction};

/// Side of the square picture the encoder takes.
pub const FORMULA_SIDE: usize = 384;
/// Longest reading; a row that is not finished by then is refused.
pub const MAX_FORMULA_TOKENS: usize = 160;
/// Values per token in the reply: id, its probability, the runner-up and its probability.
pub const VALUES_PER_TOKEN: usize = 4;
/// Starts and ends a reading.
const END: i64 = 2;

pub struct FormulaSession {
    encoder: Session,
    decoder: Session,
    threads: usize,
}

impl FormulaSession {
    /// Both must return bytes that passed [`crate::verify_model_file`]. The bytes of the encoder are freed before the
    /// decoder is read.
    pub fn new(
        encoder: impl FnOnce() -> Result<Vec<u8>, Error>,
        decoder: impl FnOnce() -> Result<Vec<u8>, Error>,
        threads: usize,
    ) -> Result<Self, Error> {
        let encoder = build_session(&encoder()?, threads)?;
        Ok(Self {
            encoder,
            decoder: build_session(&decoder()?, threads)?,
            threads,
        })
    }

    pub fn threads(&self) -> usize {
        self.threads
    }

    /// `picture` is grey, row by row, from -1 (black) to 1 (white). The reply is `[1, tokens + 1, 4]`; its last entry is
    /// the end sign, so that a reading of nothing still has one.
    pub fn read(&mut self, picture: &[f32]) -> Result<Prediction, Error> {
        if picture.len() != FORMULA_SIDE * FORMULA_SIDE {
            return Err(Error::InvalidInput);
        }
        let colours = picture.repeat(3);
        let pixels =
            TensorRef::from_array_view(([1usize, 3, FORMULA_SIDE, FORMULA_SIDE], &colours[..]))?;
        let encoded = self.encoder.run(ort::inputs!["pixel_values" => pixels])?;
        let (shape, states) = encoded[0]
            .try_extract_tensor::<f32>()
            .map_err(|_| Error::UnreadableOutput)?;
        let shape: Vec<usize> = shape
            .iter()
            .map(|&side| usize::try_from(side).unwrap_or(0))
            .collect();
        let [1, positions, width] = shape[..] else {
            return Err(Error::UnreadableOutput);
        };
        let mut ids = vec![END];
        let mut read = Vec::new();
        while ids.len() <= MAX_FORMULA_TOKENS {
            let tokens = TensorRef::from_array_view(([1usize, ids.len()], &ids[..]))?;
            let hidden = TensorRef::from_array_view(([1usize, positions, width], states))?;
            let output = self.decoder.run(ort::inputs![
                "input_ids" => tokens,
                "encoder_hidden_states" => hidden
            ])?;
            let (shape, logits) = output[0]
                .try_extract_tensor::<f32>()
                .map_err(|_| Error::UnreadableOutput)?;
            let vocabulary = shape
                .last()
                .and_then(|&size| usize::try_from(size).ok())
                .filter(|&size| size > 1 && size <= logits.len())
                .ok_or(Error::UnreadableOutput)?;
            let best = best_two(&logits[logits.len() - vocabulary..]);
            read.extend([best[0].0 as f32, best[0].1, best[1].0 as f32, best[1].1]);
            let id = best[0].0 as i64;
            if id == END {
                return Ok(Prediction {
                    dims: vec![
                        1,
                        (read.len() / VALUES_PER_TOKEN) as i64,
                        VALUES_PER_TOKEN as i64,
                    ],
                    probabilities: read,
                });
            }
            ids.push(id);
        }
        Err(Error::UnreadableOutput)
    }
}

/// The two likeliest entries with their probabilities; the first of equal ones wins.
fn best_two(logits: &[f32]) -> [(usize, f32); 2] {
    let mut best = [(0, f32::NEG_INFINITY); 2];
    for (id, &value) in logits.iter().enumerate() {
        if value > best[0].1 {
            best = [(id, value), best[0]];
        } else if value > best[1].1 {
            best[1] = (id, value);
        }
    }
    let top = best[0].1;
    let total: f32 = logits.iter().map(|value| (value - top).exp()).sum();
    best.map(|(id, value)| (id, (value - top).exp() / total))
}

#[cfg(test)]
mod tests {
    use super::best_two;

    #[test]
    fn best_two_are_ordered_probabilities() {
        let [first, second] = best_two(&[0.0, 3.0, 1.0, 2.0]);
        assert_eq!((first.0, second.0), (1, 3));
        assert!(first.1 > second.1 && first.1 + second.1 < 1.0);
        assert_eq!(best_two(&[5.0, 5.0])[0].0, 0);
    }
}
