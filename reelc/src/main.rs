//! reelc CLI: `reelc <dir-or-file> [-o out]` compiles index.reel (or the given .reel file) to index.html.
use reelc::{Diag, Env};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

/// Reads the project folder from disk; frames and the edge colour come from public/frames/<seq> via ffmpeg.
struct Disk {
    base: PathBuf,
}

impl Env for Disk {
    fn read(&self, rel: &str) -> Option<String> {
        std::fs::read(self.base.join(rel)).ok().map(text)
    }

    fn frame_count(&self, seq: &str) -> Option<usize> {
        let dir = self.base.join("public").join("frames").join(seq);
        let rd = std::fs::read_dir(dir).ok()?;
        Some(rd.filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().ends_with(".webp")).count())
    }

    /// frames.js edgeColor: average each 8 px edge strip, take the second darkest
    fn edge_color(&self, seq: &str) -> Result<String, String> {
        let file = self.base.join("public").join("frames").join(seq).join("f_001.webp");
        let strips = ["iw:8:0:0", "iw:8:0:ih-8", "8:ih:0:0", "8:ih:iw-8:0"];
        let mut cols: Vec<(f64, [u8; 3])> = vec![];
        for crop in strips {
            let out = Command::new("ffmpeg")
                .args(["-v", "error", "-y", "-i"])
                .arg(&file)
                .args(["-vf", &format!("crop={},scale=1:1", crop), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
                .output()
                .map_err(|e| format!("ffmpeg is needed for bg=\"auto\": {}", e))?;
            if !out.status.success() || out.stdout.len() < 3 {
                return Err(format!("bg=\"auto\" could not read {}", file.display()));
            }
            let px = [out.stdout[0], out.stdout[1], out.stdout[2]];
            let lum = 0.2126 * px[0] as f64 + 0.7152 * px[1] as f64 + 0.0722 * px[2] as f64;
            cols.push((lum, px));
        }
        cols.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
        let c = cols[1].1;
        Ok(format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2]))
    }
}

#[global_allocator]
static ALLOC: reelc::pool::Pool = reelc::pool::Pool;

/// File text as a String; the bytes are kept as they are when they are valid UTF-8 (no copy).
fn text(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned())
}

fn run_json(src: &str, env: &Disk) -> String {
    reelc::result_json(&reelc::compile(src, "", env))
}

fn run(args: &[String]) -> Result<(), String> {
    let mut input = None;
    let mut out = None;
    let mut json = false;
    let mut bench = 0usize;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--json" => {
                json = true;
                i += 1;
            }
            // --bench N: compile N times in-process and print the median and p90 in microseconds
            "--bench" => {
                bench = args.get(i + 1).and_then(|n| n.parse().ok()).ok_or("--bench needs a count")?;
                i += 2;
            }
            "-o" => {
                out = Some(args.get(i + 1).ok_or("-o needs a file")?.clone());
                i += 2;
            }
            a if input.is_none() => {
                input = Some(a.to_string());
                i += 1;
            }
            _ => return Err("usage: reelc <dir-or-file> [-o out]".into()),
        }
    }
    let input = input.ok_or("usage: reelc <dir-or-file> [-o out]")?;
    let p = Path::new(&input);
    let (dir, file) = if p.is_dir() { (p.to_path_buf(), p.join("index.reel")) } else { (p.parent().map(|d| d.to_path_buf()).unwrap_or_default(), p.to_path_buf()) };
    let dir = if dir.as_os_str().is_empty() { PathBuf::from(".") } else { dir };
    let src = text(std::fs::read(&file).map_err(|e| format!("{}: {}", file.display(), e))?);
    let env = Disk { base: dir.clone() };
    if bench > 0 {
        for _ in 0..20 {
            let _ = reelc::compile(&src, "", &env);
        }
        let mut us: Vec<f64> = (0..bench)
            .map(|_| {
                let t = std::time::Instant::now();
                let _ = std::hint::black_box(reelc::compile(&src, "", &env));
                t.elapsed().as_secs_f64() * 1e6
            })
            .collect();
        us.sort_by(|a, b| a.partial_cmp(b).unwrap());
        println!("median {:.0} us  p90 {:.0} us  (n={})", us[us.len() / 2], us[us.len() * 9 / 10], bench);
        return Ok(());
    }
    if json {
        println!("{}", run_json(&src, &env));
        return Ok(());
    }
    let root = "";
    let shown = file.display().to_string();
    match reelc::compile(&src, root, &env) {
        Ok(o) => {
            for w in &o.warnings {
                eprintln!("{}", fmt_diag(&shown, w, "warning"));
            }
            let dest = out.map(PathBuf::from).unwrap_or_else(|| dir.join("index.html"));
            std::fs::write(&dest, o.html).map_err(|e| format!("{}: {}", dest.display(), e))?;
            Ok(())
        }
        Err(d) => Err(fmt_diag(&shown, &d, "error")),
    }
}

/// `file:line: message` (errors), `file:line: warning: message` (warnings)
fn fmt_diag(file: &str, d: &Diag, level: &str) -> String {
    let kind = if level == "warning" { "warning: " } else { "" };
    match d.line {
        Some(l) => format!("{}:{}: {}{}", file, l, kind, d.message),
        None => format!("{}: {}{}", file, kind, d.message),
    }
}

fn main() -> ExitCode {
    // The nesting limits (200 elements, 200 expression levels) keep the recursion within about 0.5 MB of stack,
    // well inside the 8 MB main thread, so no extra thread is needed (see the test below).
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(msg) => {
            eprintln!("{}", msg);
            ExitCode::from(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The deepest page the limits allow must compile on a 1 MB stack, the wasm build's stack. This is the margin
    /// that lets the CLI run on the main thread.
    #[test]
    fn deepest_page_fits_a_one_megabyte_stack() {
        let src = format!("<reel title=\"t\">{}x{}</reel>", "<div>".repeat(199), "</div>".repeat(199));
        let ok = std::thread::Builder::new()
            .stack_size(1 << 20)
            .spawn(move || reelc::compile(&src, "", &Disk { base: PathBuf::from(".") }).is_ok())
            .unwrap()
            .join()
            .unwrap();
        assert!(ok);
    }
}
