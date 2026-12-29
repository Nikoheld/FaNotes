//! `fanotes-ocr`: the native line-OCR sidecar. `fanotes/electron/native-ocr.cjs` starts it on the first
//! conversion and exchanges [`fanotes_ort::protocol`] frames with it over stdin/stdout. ONNX Runtime and
//! the model are not touched before the first line arrives. The process exits when stdin closes.
//!
//! ```text
//! fanotes-ocr --model <path> --size <bytes> --sha256 <hex> [--runtime <onnxruntime library>]
//! ```
//!
//! With `--decoder <path> --decoder-size <bytes> --decoder-sha256 <hex>` the model is the encoder of a formula
//! model, and every frame is the picture of one formula row.
//!
//! Without `--runtime`, the ONNX Runtime library is expected next to this executable.

use std::{
    env,
    io::{self, BufReader, BufWriter, Write},
    panic::{catch_unwind, AssertUnwindSafe},
    path::PathBuf,
    process::ExitCode,
};

use fanotes_ort::{
    default_runtime_file, exit_process, load_runtime,
    protocol::{read_frame, write_frame, Frame, Reply, Request},
    verify_model_file, Error, FormulaSession, ModelDescriptor, Prediction, PylaiaSession, ENGINE,
    ONNXRUNTIME_VERSION,
};

const USAGE: &str =
    "usage: fanotes-ocr --model <path> --size <bytes> --sha256 <hex> [--runtime <library>]";

struct Options {
    model: PathBuf,
    descriptor: ModelDescriptor,
    decoder: Option<(PathBuf, ModelDescriptor)>,
    runtime: PathBuf,
}

/// The file at `path`, checked by `describe` against the limits of its kind.
fn described(
    path: Option<PathBuf>,
    size: Option<u64>,
    sha256: Option<String>,
    prefix: &str,
    describe: fn(&str, u64, &str) -> Result<ModelDescriptor, Error>,
) -> Result<(PathBuf, ModelDescriptor), String> {
    let path = path.ok_or_else(|| format!("--{prefix} is required"))?;
    let part = if prefix == "model" { "" } else { "decoder-" };
    let file = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| format!("--{prefix} must name a file"))?;
    let descriptor = describe(
        file,
        size.ok_or_else(|| format!("--{part}size is required"))?,
        &sha256.ok_or_else(|| format!("--{part}sha256 is required"))?,
    )
    .map_err(|error| error.to_string())?;
    Ok((path, descriptor))
}

fn parse_options(mut args: impl Iterator<Item = String>) -> Result<Options, String> {
    let (mut model, mut size, mut sha256, mut runtime) = (None, None, None, None);
    let (mut decoder, mut decoder_size, mut decoder_sha256) = (None, None, None);
    let bytes = |flag: &str, value: String| {
        value
            .parse::<u64>()
            .map_err(|_| format!("{flag} must be a byte count"))
    };
    while let Some(flag) = args.next() {
        let value = args.next().ok_or_else(|| format!("{flag} needs a value"))?;
        match flag.as_str() {
            "--model" => model = Some(PathBuf::from(value)),
            "--size" => size = Some(bytes(&flag, value)?),
            "--decoder" => decoder = Some(PathBuf::from(value)),
            "--decoder-size" => decoder_size = Some(bytes(&flag, value)?),
            "--decoder-sha256" => decoder_sha256 = Some(value),
            "--sha256" => sha256 = Some(value),
            "--runtime" => runtime = Some(PathBuf::from(value)),
            _ => return Err(format!("unknown option {flag}")),
        }
    }
    let decoder = if decoder.is_some() || decoder_size.is_some() || decoder_sha256.is_some() {
        Some(described(
            decoder,
            decoder_size,
            decoder_sha256,
            "decoder",
            ModelDescriptor::formula,
        )?)
    } else {
        None
    };
    let describe = if decoder.is_some() {
        ModelDescriptor::formula
    } else {
        ModelDescriptor::new
    };
    let (model, descriptor) = described(model, size, sha256, "model", describe)?;
    let runtime = match runtime {
        Some(runtime) => runtime,
        None => env::current_exe()
            .ok()
            .and_then(|executable| Some(executable.parent()?.join(default_runtime_file())))
            .ok_or("cannot locate the ONNX Runtime library next to fanotes-ocr")?,
    };
    Ok(Options {
        model,
        descriptor,
        decoder,
        runtime,
    })
}

struct Recognizer {
    options: Options,
    session: Option<PylaiaSession>,
    formula: Option<FormulaSession>,
}

impl Recognizer {
    /// The first line checks the weights against the manifest digest, then loads the runtime and builds
    /// the session from the checked bytes. A different thread count rebuilds it, as the worker did.
    fn session(&mut self, threads: usize) -> Result<&mut PylaiaSession, Error> {
        if self
            .session
            .as_ref()
            .is_some_and(|session| session.threads() != threads)
        {
            self.session = None;
        }
        if self.session.is_none() {
            let model = verify_model_file(&self.options.model, &self.options.descriptor)?;
            load_runtime(&self.options.runtime)?;
            self.session = Some(PylaiaSession::new(&model, threads)?);
        }
        Ok(self.session.as_mut().expect("session was just created"))
    }

    /// The same for a formula model; `None` when the sidecar serves lines.
    fn formula(&mut self, request: &Request) -> Option<Result<Prediction, Error>> {
        let (path, descriptor) = self.options.decoder.as_ref()?;
        if self
            .formula
            .as_ref()
            .is_some_and(|session| session.threads() != request.threads)
        {
            self.formula = None;
        }
        if self.formula.is_none() {
            let build = || {
                load_runtime(&self.options.runtime)?;
                FormulaSession::new(
                    || verify_model_file(&self.options.model, &self.options.descriptor),
                    || verify_model_file(path, descriptor),
                    request.threads,
                )
            };
            match build() {
                Ok(session) => self.formula = Some(session),
                Err(error) => return Some(Err(error)),
            }
        }
        Some(self.formula.as_mut()?.read(&request.input))
    }

    fn reply(&mut self, frame: &Frame) -> Frame {
        let request = match Request::parse(frame) {
            Ok(request) => request,
            Err((id, error)) => return Reply::error(&id, &error),
        };
        let outcome = self.formula(&request).unwrap_or_else(|| {
            self.session(request.threads)?.run(
                request.width,
                request.height,
                &request.input_name,
                &request.output_name,
                &request.input,
            )
        });
        match outcome {
            Ok(prediction) => Reply::prediction(&request.id, &prediction),
            Err(error) => Reply::error(&request.id, &error),
        }
    }
}

fn main() -> ExitCode {
    let mut args = env::args().skip(1).peekable();
    if args.peek().map(String::as_str) == Some("--version") {
        println!(
            "fanotes-ocr {} ({ENGINE}, ONNX Runtime {ONNXRUNTIME_VERSION})",
            env!("CARGO_PKG_VERSION")
        );
        return ExitCode::SUCCESS;
    }
    let options = match parse_options(args) {
        Ok(options) => options,
        Err(message) => {
            eprintln!("fanotes-ocr: {message}\n{USAGE}");
            return ExitCode::from(64);
        }
    };
    let mut recognizer = Recognizer {
        options,
        session: None,
        formula: None,
    };
    // A panic must not end in a regular exit either: with a session created, that crashes (see
    // `exit_process`). The default hook has printed the message by then.
    let code = catch_unwind(AssertUnwindSafe(|| serve(&mut recognizer))).unwrap_or(70);
    drop(recognizer);
    exit_process(code)
}

/// The app may have died and closed stderr together with stdin and stdout; `eprintln!` would panic.
fn report(error: &dyn std::fmt::Display) {
    let _ = writeln!(io::stderr(), "fanotes-ocr: {error}");
}

/// Answers frames until stdin closes (0), the stream breaks (65) or stdout fails (74). Replies are
/// flushed frame by frame, so nothing is lost when [`exit_process`] skips exit-time destructors.
fn serve(recognizer: &mut Recognizer) -> u8 {
    let mut input = BufReader::new(io::stdin().lock());
    let mut output = BufWriter::new(io::stdout().lock());
    loop {
        let frame = match read_frame(&mut input) {
            Ok(Some(frame)) => frame,
            Ok(None) => return 0,
            Err(error) => {
                report(&error);
                return 65;
            }
        };
        let reply = recognizer.reply(&frame);
        if let Err(error) = write_frame(&mut output, &reply.header, &reply.payload) {
            report(&error);
            return 74;
        }
    }
}
