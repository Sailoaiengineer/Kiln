//! The Reel tags (compile.js `tags`): each one turns its element into HTML.
use crate::compile::*;
use crate::Diag;
use crate::eval::Scope;
use crate::value::*;
use std::rc::Rc;

type El = (usize, usize);

/// The names compile.js's `tags` object handles (component and import are handled as tags too).
pub fn is_handled_tag(name: &str) -> bool {
    static SET: std::sync::OnceLock<std::collections::BTreeSet<&'static str>> = std::sync::OnceLock::new();
    SET.get_or_init(|| HANDLED.iter().copied().collect()).contains(name)
}

const HANDLED: &[&str] = &[
    "component", "import", "each", "slot", "when", "step", "horizontal", "clip", "ride", "beat", "section", "scramble", "count", "marquee", "stack", "snap", "progress", "video", "still", "image", "audio", "model", "camera", "haze", "fog", "lightrays", "grain", "bloom", "vignette", "shader", "bars", "facts", "fact", "end", "light", "cta", "fine", "nav", "dust", "theme", "font", "meta", "seo", "line", "compare", "form", "field", "menu", "footer", "loader", "intro", "cursor", "magnetic", "hover",
];

/// a copy of the attributes without the given names
fn without(a: &Attrs, keys: &[&str]) -> Attrs {
    a.iter().filter(|(k, _)| !keys.contains(&k.as_str())).cloned().collect()
}

/// attributes whose value is defined (not undefined)
fn defined(a: &Attrs, k: &str) -> bool {
    !matches!(attr_get(a, k), Value::Undef)
}

fn v_str(s: &str) -> Value {
    Value::Str(Rc::from(s))
}

/// v === '' ? true : v
fn bare_empty(v: Value) -> Value {
    match &v {
        Value::Str(s) if s.is_empty() => Value::Bool(true),
        _ => v,
    }
}

/// pct(v) || default: String(v ?? '').replace('%', ''), the default when empty
fn pct_or(v: &Value, default: &str) -> CR<Value> {
    let s = vstr(v)?.replacen('%', "", 1);
    Ok(v_str(if s.is_empty() { default } else { &s }))
}

/// extra(a, cls): class, data-* and motion attributes that pass through
fn extra(a: &Attrs, cls: &str) -> CR<String> {
    let mut parts: Vec<String> = vec![];
    if !cls.is_empty() {
        parts.push(cls.to_string());
    }
    let class_v = attr_get(a, "class");
    if class_v.truthy() {
        parts.push(vstr(&class_v)?);
    }
    let c = parts.join(" ");
    let mut out = if c.is_empty() { String::new() } else { attr("class", &v_str(&c))? };
    let moving = defined(a, "from") || defined(a, "to");
    for (k, v) in a {
        if k.starts_with("data-") || (moving && MOTION.contains(&k.as_str()) && k != "at") {
            let name = if k.starts_with("data-") { k.clone() } else { format!("data-{}", k) };
            out.push_str(&attr(&name, &bare_empty(v.clone()))?);
        }
    }
    if attr_get(a, "split").truthy() {
        out.push_str(&attr("data-split", &attr_get(a, "split"))?);
    }
    Ok(out)
}

/// data(a, keys): optional tag attributes -> data-*; a bare one becomes a bare data attribute
fn data(a: &Attrs, keys: &[&str]) -> CR<String> {
    let mut out = String::new();
    for k in keys {
        out.push_str(&attr(&format!("data-{}", k), &bare_empty(attr_get(a, k)))?);
    }
    Ok(out)
}

/// feather="0.05": the canvas fades into the page on all sides (bare feather = 0.05)
fn feather(a: &Attrs) -> CR<String> {
    let f = attr_get(a, "feather");
    if matches!(f, Value::Undef) {
        return Ok(String::new());
    }
    let n = eval_num(&f)?;
    let n = if n.is_nan() || n == 0.0 { 0.05 } else { n };
    let v = n.max(0.0).min(0.5) * 100.0;
    Ok(attr_s_pair("style", &format!("--feather: {}%", num_to_string(v))))
}

fn attr_s_pair(name: &str, v: &str) -> String {
    format!(" {}=\"{}\"", name, esc_s(v))
}

fn eval_num(v: &Value) -> CR<f64> {
    crate::eval::to_number(v).map_err(|e| ex_diag(e, None))
}

fn seq_data(a: &Attrs) -> CR<String> {
    let mut out = data(a, &["fy", "phone-fx", "phone-fy", "grade", "blend", "scrub", "out", "bg"])?;
    out.push_str(&attr("data-clip-bloom", &bare_empty(attr_get(a, "bloom")))?);
    out.push_str(&attr("data-clip-bloom-threshold", &attr_get(a, "bloom-threshold"))?);
    out.push_str(&attr("data-clip-halation", &bare_empty(attr_get(a, "halation")))?);
    out.push_str(&attr("data-clip-grain", &bare_empty(attr_get(a, "grain")))?);
    out.push_str(&attr("data-motion-blur", &bare_empty(attr_get(a, "blur")))?);
    Ok(out)
}

/// digits of a whatsapp number: String(v).replace(/\D/g, '')
fn digits_of(v: &Value) -> CR<String> {
    Ok(vstr(v)?.chars().filter(|c| c.is_ascii_digit()).collect())
}

fn external(href: &Value) -> CR<bool> {
    let s = if href.truthy() { vstr(href)? } else { String::new() };
    Ok(s.starts_with("http:") || s.starts_with("https:"))
}

fn link_attrs(href: &Value) -> CR<String> {
    let mut out = attr("href", href)?;
    if external(href)? {
        out.push_str(" target=\"_blank\" rel=\"noopener\"");
    }
    Ok(out)
}

impl<'e> Compiler<'e> {
    fn raw(&mut self, el: El) -> CR<Rc<Vec<(String, String)>>> {
        self.raw_attrs(el)
    }

    /// Returns None when `t` is not a Reel tag handled here.
    pub fn tag_fn(&mut self, t: &str, doc: usize, n: usize, scope: &Scope) -> Option<CR<String>> {
        let el = (doc, n);
        let r = match t {
            "component" | "import" | "snap" => Ok(String::new()),
            "each" => self.t_each(el, scope),
            "slot" => Ok(match scope.iter().rev().find(|(k, _)| &**k == "__slot") {
                Some((_, Value::Str(s))) => s.to_string(),
                _ => String::new(),
            }),
            "when" => self.t_when(el, scope),
            "step" => self.t_step(el, scope),
            "horizontal" => self.t_horizontal(el, scope),
            "clip" => self.t_clip(el, scope, false),
            "ride" => self.t_clip(el, scope, true),
            "beat" => self.t_beat(el, scope),
            "section" => self.t_section(el, scope),
            "scramble" => self.t_scramble(el, scope),
            "count" => self.t_count(el, scope),
            "marquee" => self.t_marquee(el, scope),
            "stack" => self.t_simple(el, scope, "div", "stack", " data-stack"),
            "progress" => self.t_progress(el, scope),
            "video" => self.t_video(el, scope),
            "still" => self.t_still(el, scope),
            "image" => self.t_image(el, scope),
            "audio" => self.t_audio(el, scope),
            "model" => self.t_model(el, scope),
            "camera" => Err(Diag { message: "<camera>: must be inside <model>".into(), line: None, tag: Some("camera".into()), fix: None }),
            "haze" => self.t_fx(el, scope, "haze", &["color"]),
            "fog" => self.t_fx(el, scope, "fog", &["color"]),
            "lightrays" => self.t_fx(el, scope, "lightrays", &["source", "color", "intensity", "light"]),
            "grain" => self.t_fx(el, scope, "grain", &["amount"]),
            "bloom" => self.t_fx(el, scope, "bloom", &[]),
            "vignette" => self.t_fx(el, scope, "vignette", &["amount", "soft", "warm"]),
            "shader" => self.t_shader(el, scope),
            "bars" => self.t_bars(el, scope),
            "facts" => self.t_facts(el, scope),
            "fact" => self.t_fact(el, scope),
            "end" => self.t_end(el, scope),
            "light" => self.t_light(el, scope),
            "cta" => self.t_cta(el, scope),
            "fine" => self.t_simple(el, scope, "p", "fine", ""),
            "nav" => self.t_nav(el, scope),
            "dust" => self.t_dust(el, scope),
            "theme" => self.t_theme(el, scope),
            "font" => self.t_font(el, scope),
            "meta" => self.collect_seo(el, scope, "meta"),
            "seo" => self.collect_seo(el, scope, "seo"),
            "line" => self.t_line(el, scope),
            "compare" => self.t_compare(el, scope),
            "form" => self.t_form(el, scope),
            "field" => self.t_field(el, scope),
            "menu" => self.t_menu(el, scope),
            "footer" => self.t_simple(el, scope, "footer", "reel-footer", " data-footer"),
            "loader" => self.t_simple(el, scope, "div", "reel-loader", " data-loader aria-live=\"polite\" aria-busy=\"true\""),
            "intro" => self.t_simple(el, scope, "div", "reel-intro", " data-intro"),
            "cursor" => self.t_cursor(el, scope),
            "magnetic" => self.t_magnetic(el, scope),
            "hover" => self.t_hover(el, scope),
            _ => return None,
        };
        Some(r)
    }

    fn t_each(&mut self, el: El, scope: &Scope) -> CR<String> {
        let raw = self.raw(el)?;
        let get = |k: &str| raw.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone()).filter(|s| !s.is_empty());
        let (Some(inn), Some(as_)) = (get("in"), get("as")) else {
            return self.fail("each", "needs in=\"expression\" and as=\"name\"", Some(el), None);
        };
        let index_name = get("index").unwrap_or_else(|| "index".into());
        let list = self.ev(&inn, scope)?;
        let Value::Arr(items) = list else {
            return self.fail("each", &format!("in=\"{}\" is not a list", inn), Some(el), Some("in= must evaluate to an array"));
        };
        let items: Vec<Value> = items.borrow().clone();
        let kids = self.kids_of(el);
        let mut out = String::new();
        for (i, item) in items.into_iter().enumerate() {
            self.tick()?;
            let mut s2 = scope.clone();
            set_scope(&mut s2, &as_, item);
            set_scope(&mut s2, &index_name, Value::Num(i as f64));
            out.push_str(&self.kids(el.0, &kids, &s2)?);
            if out.len() > crate::MAX_OUTPUT {
                return Err(output_limit());
            }
        }
        Ok(out)
    }

    fn t_when(&mut self, el: El, scope: &Scope) -> CR<String> {
        let raw = self.raw(el)?;
        let Some(k) = ["phone", "desktop", "motion", "reduced"].iter().find(|k| raw.iter().any(|(n, _)| n == *k)) else {
            return self.fail("when", "needs phone, desktop, motion or reduced", Some(el), None);
        };
        let kids = self.kids_of(el);
        Ok(format!("<div class=\"when-{}\">{}</div>", k, self.kids(el.0, &kids, scope)?))
    }

    fn t_step(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !defined(&a, "at") {
            return self.fail("step", "needs at=\"0..1\"", Some(el), Some("add at=\"0\" through at=\"1\""));
        }
        let kids = self.kids_of(el);
        let inner = self.kids(el.0, &kids, scope)?;
        Ok(format!("<div{}{}>{}</div>", extra(&a, "step")?, attr("data-at", &attr_get(&a, "at"))?, inner))
    }

    fn t_horizontal(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let kids = self.kids_of(el);
        let inner = self.kids(el.0, &kids, scope)?;
        Ok(format!("<div{} data-horizontal{}>{}</div>", extra(&a, "")?, data(&a, &["tilt", "scrub"])?, inner))
    }

    fn t_clip(&mut self, el: El, scope: &Scope, ride: bool) -> CR<String> {
        let tag = if ride { "ride" } else { "clip" };
        let a = self.a(el, scope)?;
        let id = if attr_get(&a, "id").truthy() { attr_get(&a, "id") } else { attr_get(&a, "seq") };
        if !id.truthy() {
            let fix = if ride { "add id=\"film\" or seq=\"film\"" } else { "add id=\"hero\" or seq=\"hero\"" };
            return self.fail(tag, "needs id or seq", Some(el), Some(fix));
        }
        let seq = if attr_get(&a, "seq").truthy() { attr_get(&a, "seq") } else { id.clone() };
        let mut frames = Value::Num(eval_num(&attr_get(&a, "frames"))?);
        if !frames.truthy() {
            let seq_s = match &seq {
                Value::Str(s) => s.to_string(),
                other => {
                    let shown = vstr(other)?;
                    return Err(fail_diag(tag, &format!("The \"path\" argument must be of type string. Received type {} ({})", other.type_of(), shown), None, None));
                }
            };
            if let Some(count) = self.env.frame_count(&seq_s) {
                frames = Value::Num(count as f64);
            }
            if !frames.truthy() {
                let seq_t = vstr(&seq)?;
                return self.fail(tag, &format!("no frames for \"{}\": run  reel frames <clip.mp4> {}", seq_t, seq_t), Some(el), None);
            }
        }
        self.clips.push(Clip { id: id.clone(), seq: seq.clone(), frames: frames.clone(), alt: attr_get(&a, "alt"), src: attr_get(&a, "src") });
        let (snap, rest) = self.snap_bits(el, scope, &a)?;
        let mut head = format!("<section{}{}{} data-pin{}{}", attr("id", &id)?, extra(&a, "seq pinned")?, if ride { " data-ride" } else { "" }, attr("data-seq", &seq)?, attr("data-frames", &frames)?);
        if ride {
            head.push_str(&format!("{}", attr("data-anchors", &attr_get(&a, "anchors"))?));
        }
        head.push_str(&attr("data-length", &pct_or(&attr_get(&a, "length"), "250")?)?);
        head.push_str(&attr("data-fx", &attr_get(&a, "fx"))?);
        head.push_str(&attr("data-phone-scale", &attr_get(&a, "phone-scale"))?);
        head.push_str(&seq_data(&a)?);
        head.push_str(&snap);
        head.push('>');
        let kids = self.kids_of(rest);
        let inner = self.kids(rest.0, &kids, scope)?;
        let cue = if defined(&a, "cue") {
            let c = attr_get(&a, "cue");
            let c = if c.truthy() { vstr(&c)? } else { "Scroll".into() };
            format!("<p class=\"scroll-cue\" aria-hidden=\"true\">{}</p>", esc_s(&c))
        } else {
            String::new()
        };
        Ok(format!("{}<canvas class=\"seq-cv\"{}{}></canvas>{}{}</section>", head, attr("aria-label", &attr_get(&a, "alt"))?, feather(&a)?, inner, cue))
    }

    /// snapBits(el, scope, a): the data-snap attributes (and the element to render, always el)
    fn snap_bits(&mut self, el: El, scope: &Scope, a: &Attrs) -> CR<(String, El)> {
        let child = self.find_snap(el.0, el.1);
        if !defined(a, "snap") && child.is_none() {
            return Ok((String::new(), el));
        }
        let snap = attr_get(a, "snap");
        let pts = if defined(a, "snap") && !matches!(&snap, Value::Bool(true)) && !matches!(&snap, Value::Str(s) if s.is_empty()) {
            snap
        } else if let Some(c) = child {
            let raw = self.raw((el.0, c))?;
            match raw.iter().find(|(k, _)| k == "points") {
                Some((_, v)) => self.val(v, scope)?,
                None => Value::Undef,
            }
        } else {
            Value::Undef
        };
        let mut bits = " data-snap".to_string();
        if !matches!(pts, Value::Undef | Value::Bool(true)) && !matches!(&pts, Value::Str(s) if s.is_empty()) {
            bits.push_str(&attr("data-snap-points", &pts)?);
        }
        Ok((bits, el))
    }

    /// findSnap: the first <snap> at any depth (document order)
    fn find_snap(&self, doc: usize, n: usize) -> Option<usize> {
        for &k in &self.docs[doc].nodes[n].kids {
            if !self.docs[doc].is_elem(k) {
                continue;
            }
            if self.docs[doc].is_named(k, "snap") {
                return Some(k);
            }
            if let Some(deep) = self.find_snap(doc, k) {
                return Some(deep);
            }
        }
        None
    }

    fn t_beat(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let pos_v = if attr_get(&a, "pos").truthy() { attr_get(&a, "pos") } else { v_str("right") };
        let pos = match &pos_v {
            Value::Str(s) if &**s == "bottom-left" => "bl",
            Value::Str(s) if &**s == "right" => "r",
            _ => {
                let shown = vstr(&pos_v)?;
                return self.fail("beat", &format!("pos=\"{}\" must be bottom-left or right", shown), Some(el), Some("use pos=\"bottom-left\" or pos=\"right\""));
            }
        };
        let kids = self.kids_of(el);
        let inner = self.kids(el.0, &kids, scope)?;
        Ok(format!("<div{}{}>{}</div>", extra(&a, &format!("beat beat-{}", pos))?, attr("data-at", &attr_get(&a, "at"))?, inner))
    }

    fn t_section(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let (snap, rest) = self.snap_bits(el, scope, &a)?;
        let raw = self.raw(el)?;
        if !raw.iter().any(|(k, _)| k == "pin") {
            if snap.is_empty() {
                return Ok(self.element(el.0, el.1, scope)?);
            }
            let moving = defined(&a, "from") || defined(&a, "to") || defined(&a, "parallax");
            let mut attrs = String::new();
            for (k, v) in raw.iter() {
                if k == "snap" || k == "split" {
                    continue;
                }
                let name = if moving && MOTION.contains(&k.as_str()) { format!("data-{}", k) } else { k.clone() };
                let val = if v.is_empty() { Value::Bool(true) } else { self.val(v, scope)? };
                attrs.push_str(&attr(&name, &val)?);
            }
            let split = if attr_get(&a, "split").truthy() { attr("data-split", &attr_get(&a, "split"))? } else { String::new() };
            let kids = self.kids_of(rest);
            let inner = self.kids(rest.0, &kids, scope)?;
            return Ok(format!("<section{}{}{}>{}</section>", attrs, split, snap, inner));
        }
        let kids = self.kids_of(rest);
        let len = pct_or(&attr_get(&a, "length"), "150")?;
        let head = format!("<section{}{} data-pin{}{}{}>", attr("id", &attr_get(&a, "id"))?, extra(&a, "pinned")?, attr("data-length", &len)?, data(&a, &["scrub", "out", "bg"])?, snap);
        let inner = self.kids(rest.0, &kids, scope)?;
        Ok(format!("{}{}</section>", head, inner))
    }

    fn t_scramble(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let kids = self.kids_of(el);
        let body = crate::value::trim(&self.kids(el.0, &kids, scope)?).to_string();
        if body.is_empty() {
            return self.fail("scramble", "needs text", Some(el), Some("put the words to scramble inside the tag"));
        }
        let pass = without(&a, &["at", "chars", "dur"]);
        Ok(format!("<span{} data-scramble{}{}{}>{}</span>", extra(&pass, "scramble")?, attr("data-at", &attr_get(&a, "at"))?, attr("data-chars", &attr_get(&a, "chars"))?, attr("data-dur", &attr_get(&a, "dur"))?, body))
    }

    fn t_count(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let to = attr_get(&a, "to");
        if matches!(to, Value::Undef) || matches!(&to, Value::Str(s) if s.is_empty()) {
            return self.fail("count", "needs to", Some(el), Some("add to=\"100\" (and optionally source=\"…\" for the real figure)"));
        }
        let from = match attr_get(&a, "from") {
            Value::Undef | Value::Null => v_str("0"),
            v => v,
        };
        let pass = without(&a, &["from", "to", "source", "dur", "at"]);
        let from_s = vstr(&from)?;
        let head = format!("<span{}{}{}{}{}", extra(&pass, "count")?, attr("data-to", &to)?, attr("data-from", &from)?, attr("data-source", &attr_get(&a, "source"))?, attr("data-dur", &attr_get(&a, "dur"))?);
        Ok(format!("{}{}>{}</span>", head, attr("data-at", &attr_get(&a, "at"))?, esc_s(&from_s)))
    }

    fn t_marquee(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let pass = without(&a, &["speed", "reverse"]);
        let kids = self.kids_of(el);
        let inner = self.kids(el.0, &kids, scope)?;
        let rev = if defined(&a, "reverse") { " data-reverse" } else { "" };
        Ok(format!("<div{} data-marquee{}{}>{}</div>", extra(&pass, "marquee")?, attr("data-speed", &attr_get(&a, "speed"))?, rev, inner))
    }

    /// A tag that is a wrapper around its children with the given class and fixed extra attributes
    fn t_simple(&mut self, el: El, scope: &Scope, tag: &str, cls: &str, bits: &str) -> CR<String> {
        let a = self.a(el, scope)?;
        let extra_s = extra(&a, cls)?;
        let kids = self.kids_of(el);
        let inner = self.kids(el.0, &kids, scope)?;
        Ok(format!("<{}{}{}>{}</{}>", tag, extra_s, bits, inner, tag))
    }

    fn t_progress(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !attr_get(&a, "for").truthy() {
            return self.fail("progress", "needs for=\"page|#id\"", Some(el), Some("add for=\"page\" or for=\"#hero\""));
        }
        let pass = without(&a, &["for"]);
        Ok(format!("<div{}{} role=\"progressbar\"></div>", extra(&pass, "progress")?, attr("data-progress", &attr_get(&a, "for"))?))
    }

    fn t_video(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !attr_get(&a, "src").truthy() {
            return self.fail("video", "needs src", Some(el), Some("add src=\"/clip.mp4\""));
        }
        let pass = without(&a, &["src", "scrub", "muted", "loop", "playsinline"]);
        let scrub = defined(&a, "scrub");
        let inline = scrub || defined(&a, "playsinline");
        Ok(format!(
            "<video{}{}{}{}{}{}></video>",
            extra(&pass, "reel-video")?,
            attr("src", &attr_get(&a, "src"))?,
            if defined(&a, "muted") { " muted" } else { "" },
            if defined(&a, "loop") { " loop" } else { "" },
            if inline { " playsinline" } else { "" },
            if scrub { " data-scrub" } else { "" }
        ))
    }

    fn t_still(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !attr_get(&a, "start").truthy() || !attr_get(&a, "end").truthy() {
            return self.fail("still", "needs start and end", Some(el), Some("add start=\"/a.webp\" end=\"/b.webp\""));
        }
        let pass = without(&a, &["start", "end"]);
        Ok(format!(
            "<div{} data-still><img data-still=\"start\"{} alt=\"\" /><img data-still=\"end\"{} alt=\"\" /></div>",
            extra(&pass, "still")?,
            attr("src", &attr_get(&a, "start"))?,
            attr("src", &attr_get(&a, "end"))?
        ))
    }

    fn t_image(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !attr_get(&a, "src").truthy() {
            return self.fail("image", "needs src", Some(el), Some("add src=\"/photo.jpg\""));
        }
        if !defined(&a, "alt") {
            return self.fail("image", "needs alt", Some(el), Some("add alt=\"…\" describing the image"));
        }
        let pass = without(&a, &["src", "alt", "parallax", "depth"]);
        let par = if defined(&a, "parallax") { attr("data-parallax", &bare_empty(attr_get(&a, "parallax")))? } else { String::new() };
        let dep = if defined(&a, "depth") { attr("data-depth", &bare_empty(attr_get(&a, "depth")))? } else { String::new() };
        Ok(format!("<img{}{}{}{}{} />", extra(&pass, "reel-image")?, attr("src", &attr_get(&a, "src"))?, attr("alt", &attr_get(&a, "alt"))?, par, dep))
    }

    fn t_audio(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !attr_get(&a, "src").truthy() {
            return self.fail("audio", "needs src", Some(el), Some("add src=\"/sound.mp3\""));
        }
        let pass = without(&a, &["src", "scroll", "muted"]);
        Ok(format!("<audio{}{} muted{}></audio>", extra(&pass, "reel-audio")?, attr("src", &attr_get(&a, "src"))?, if defined(&a, "scroll") { " data-scroll-audio" } else { "" }))
    }

    fn t_model(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !attr_get(&a, "src").truthy() {
            return self.fail("model", "needs src", Some(el), Some("add src=\"/model.glb\""));
        }
        let cam = self.docs[el.0].nodes[el.1].kids.iter().copied().find(|&k| self.docs[el.0].is_named(k, "camera"));
        let mut ca: Attrs = vec![];
        if let Some(c) = cam {
            ca = self.a((el.0, c), scope)?;
            let p = attr_get(&ca, "path");
            if matches!(p, Value::Undef) || matches!(&p, Value::Str(s) if s.is_empty()) {
                return self.fail("camera", "needs path", Some((el.0, c)), Some("add path=\"[[0,0,5],[0,0,0]]\" or path=\"cam.json\""));
            }
        }
        let pass = without(&a, &["src", "hdri", "auto-rotate"]);
        Ok(format!(
            "<div{} data-model{}{}{}{}{}{}{}{}><canvas></canvas></div>",
            extra(&pass, "reel-model")?,
            attr("data-src", &attr_get(&a, "src"))?,
            attr("data-hdri", &attr_get(&a, "hdri"))?,
            if defined(&a, "auto-rotate") { " data-auto-rotate" } else { "" },
            attr("data-camera-path", &attr_get(&ca, "path"))?,
            attr("data-camera-target", &attr_get(&ca, "target"))?,
            attr("data-camera-fov", &attr_get(&ca, "fov"))?,
            data(&a, &["shadow", "clip", "exposure", "tone", "env-intensity", "poster"])?,
            attr("data-model-ao", &bare_empty(attr_get(&a, "ao")))? + &attr("data-model-bloom", &bare_empty(attr_get(&a, "bloom")))?
        ))
    }

    fn t_fx(&mut self, el: El, scope: &Scope, kind: &str, keys: &[&str]) -> CR<String> {
        let a = self.a(el, scope)?;
        Ok(format!("<div class=\"reel-fx\"><canvas{} data-{}{} aria-hidden=\"true\"></canvas></div>", extra(&a, "")?, kind, data(&a, keys)?))
    }

    fn t_shader(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !attr_get(&a, "src").truthy() {
            return self.fail("shader", "needs src", Some(el), Some("add src=\"/shader.glsl\" (or .frag)"));
        }
        let pass = without(&a, &["src"]);
        Ok(format!("<div class=\"reel-fx\"><canvas{} data-shader{} aria-hidden=\"true\"></canvas></div>", extra(&pass, "")?, attr("data-src", &attr_get(&a, "src"))?))
    }

    fn element_children_named(&self, el: El, name: &str) -> Vec<usize> {
        self.docs[el.0].nodes[el.1].kids.iter().copied().filter(|&k| self.docs[el.0].is_named(k, name)).collect()
    }

    fn t_bars(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !eval_num(&attr_get(&a, "max"))?.is_normal_or_nonzero() {
            return self.fail("bars", "needs max (the value of a full-height bar)", Some(el), Some("add max=\"320\""));
        }
        let bars: Vec<usize> = self.element_children_named(el, "bar");
        let rest_kids: Vec<usize> = self.docs[el.0].nodes[el.1].kids.iter().copied().filter(|&k| !self.docs[el.0].is_named(k, "bar")).collect();
        let unit = match attr_get(&a, "unit") {
            u if u.truthy() => format!(" {}", vstr(&u)?),
            _ => String::new(),
        };
        let label = if attr_get(&a, "label").truthy() {
            vstr(&attr_get(&a, "label"))?
        } else {
            let mut parts = vec![];
            for &b in &bars {
                let raw = self.raw((el.0, b))?;
                let v = match raw.iter().find(|(k, _)| k == "value") {
                    Some((_, v)) => self.val(v, scope)?,
                    None => Value::Undef,
                };
                parts.push(format!("{}, {}{}", self.text_el((el.0, b)), to_str(&v)?, unit));
            }
            format!("Bar chart: {}.", parts.join(". "))
        };
        let mut body = String::new();
        for &b in &bars {
            let raw = self.raw((el.0, b))?;
            let v = match raw.iter().find(|(k, _)| k == "value") {
                Some((_, v)) => self.val(v, scope)?,
                None => Value::Undef,
            };
            let bad = match &v {
                Value::Undef => true,
                Value::Str(s) => s.is_empty() || str_to_num(s).is_nan(),
                other => eval_num(other)?.is_nan(),
            };
            if bad {
                return self.fail("bar", &format!("\"{}\" needs a numeric value", self.text_el((el.0, b))), Some((el.0, b)), Some("add value=\"255\""));
            }
            let now = if raw.iter().any(|(k, _)| k == "now") { " bar-now" } else { "" };
            let kids = self.kids_of((el.0, b));
            let lbl = self.kids(el.0, &kids, scope)?;
            body.push_str(&format!(
                "<div class=\"bar{}\"{}><span class=\"bar-val\"><b>0</b>{}</span><span class=\"bar-fill\"></span><span class=\"bar-label\">{}</span></div>",
                now,
                attr("data-value", &v)?,
                esc_s(&unit),
                lbl
            ));
        }
        let rest_kids_s = self.kids(el.0, &rest_kids, scope)?;
        let kicker = if attr_get(&a, "kicker").truthy() { format!("<p class=\"kicker\">{}</p>", esc_s(&vstr(&attr_get(&a, "kicker"))?)) } else { String::new() };
        let title = if attr_get(&a, "title").truthy() { format!("<h2 class=\"title\">{}</h2>", esc_s(&vstr(&attr_get(&a, "title"))?)) } else { String::new() };
        let len = pct_or(&attr_get(&a, "length"), "160")?;
        Ok(format!(
            "<section{}{} data-pin{}{}><div class=\"bars-inner\">{}{}<div class=\"bars\" role=\"img\"{}>{}</div>{}</div></section>",
            attr("id", &attr_get(&a, "id"))?,
            extra(&a, "")?,
            attr("data-length", &len)?,
            attr("data-max", &attr_get(&a, "max"))?,
            kicker,
            title,
            attr("aria-label", &v_str(&label))?,
            body,
            rest_kids_s
        ))
    }

    /// text(el): el.text.trim() as a string
    pub fn text_el(&self, el: El) -> String {
        text_of_el(self, el)
    }

    fn t_facts(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let kids = self.kids_of(el);
        let inner = self.kids(el.0, &kids, scope)?;
        Ok(format!("<ul{}>{}</ul>", extra(&a, "facts")?, inner))
    }

    fn t_fact(&mut self, el: El, scope: &Scope) -> CR<String> {
        let raw = self.raw(el)?;
        let v = match raw.iter().find(|(k, _)| k == "value") {
            Some((_, v)) => self.val(v, scope)?,
            None => Value::Undef,
        };
        let kids = self.kids_of(el);
        let inner = crate::value::trim(&self.kids(el.0, &kids, scope)?).to_string();
        Ok(format!("<li><b>{}</b> {}</li>", esc_s(&vstr(&v)?), inner))
    }

    fn t_end(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let kids = self.kids_of(el);
        let inner = self.kids(el.0, &kids, scope)?;
        Ok(format!("<section{}{}>{}</section>", attr("id", &attr_get(&a, "id"))?, extra(&a, "reel-end")?, inner))
    }

    fn t_light(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let tag_v = if attr_get(&a, "as").truthy() { attr_get(&a, "as") } else { v_str("p") };
        let tag = vstr(&tag_v)?;
        let pass = without(&a, &["split", "as"]);
        let text = text_of_el(self, el);
        let v = self.val(&text, scope)?;
        let words = split_ws(&to_str(&v)?);
        let spans: Vec<String> = words.iter().map(|w| format!("<span>{}</span>", esc_s(w))).collect();
        Ok(format!("<{}{}>{}</{}>", tag, extra(&pass, "light")?, spans.join(" "), tag))
    }

    fn t_cta(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let href = if attr_get(&a, "whatsapp").truthy() {
            v_str(&format!("https://wa.me/{}", digits_of(&attr_get(&a, "whatsapp"))?))
        } else {
            attr_get(&a, "href")
        };
        if !href.truthy() {
            return self.fail("cta", "needs href or whatsapp", Some(el), Some("add href=\"https://…\" or whatsapp=\"+60…\""));
        }
        let kids = self.kids_of(el);
        let inner = self.kids(el.0, &kids, scope)?;
        Ok(format!("<a{}{}>{}</a>", extra(&a, "end-cta")?, link_attrs(&href)?, inner))
    }

    fn t_nav(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let logo = self.element_children_named(el, "logo").first().copied();
        if !defined(&a, "brand") && logo.is_none() {
            return Ok(self.element(el.0, el.1, scope)?);
        }
        let kids = self.docs[el.0].nodes[el.1].kids.clone();
        let mut links = String::new();
        for k in kids {
            if !self.docs[el.0].is_elem(k) || Some(k) == logo {
                continue;
            }
            if self.docs[el.0].is_named(k, "a") {
                let raw = self.raw((el.0, k))?;
                let href = match raw.iter().find(|(n, _)| n == "href") {
                    Some((_, v)) => self.val(v, scope)?,
                    None => Value::Undef,
                };
                let kk = self.kids_of((el.0, k));
                let inner = self.kids(el.0, &kk, scope)?;
                links.push_str(&format!("<a{}>{}</a>", link_attrs(&href)?, inner));
            } else {
                links.push_str(&self.node(el.0, k, scope)?);
            }
        }
        let brand = attr_get(&a, "brand");
        let mark = attr_get(&a, "mark");
        let label_base = {
            let b = if matches!(brand, Value::Undef | Value::Null) { String::new() } else { vstr(&brand)? };
            let m = if mark.truthy() { vstr(&mark)? } else { String::new() };
            crate::value::trim(&format!("{} {}", b, m)).to_string()
        };
        let label_v = if attr_get(&a, "label").truthy() { vstr(&attr_get(&a, "label"))? } else { label_base };
        let label = format!("{}, back to top", label_v);
        let inner = match logo {
            Some(l) => {
                let kk = self.kids_of((el.0, l));
                self.kids(el.0, &kk, scope)?
            }
            None => format!("{}{}", esc_s(&vstr(&brand)?), if mark.truthy() { format!(" <span>{}</span>", esc_s(&vstr(&mark)?)) } else { String::new() }),
        };
        let logo_cls = match logo {
            Some(l) => {
                let raw = self.raw((el.0, l))?;
                match raw.iter().find(|(k, _)| k == "class") {
                    Some((_, c)) if !c.is_empty() => format!(" {}", esc_s(c)),
                    _ => String::new(),
                }
            }
            None => String::new(),
        };
        let href = if attr_get(&a, "href").truthy() { attr_get(&a, "href") } else { v_str("#top") };
        self.nav = format!(
            "<header{}>\n    <a class=\"logo{}\"{}{}>{}</a>\n    <nav aria-label=\"Sections\">{}</nav>\n  </header>",
            extra(&a, "nav")?,
            logo_cls,
            attr("href", &href)?,
            attr("aria-label", &v_str(&label))?,
            inner,
            links
        );
        Ok(String::new())
    }

    fn t_dust(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        self.dust = format!(
            "<canvas id=\"dust\" aria-hidden=\"true\"{}{}{}{}></canvas>",
            attr("data-color", &attr_get(&a, "color"))?,
            attr("data-count", &attr_get(&a, "count"))?,
            attr("data-focus", &attr_get(&a, "focus"))?,
            attr("data-light", &attr_get(&a, "light"))?
        );
        Ok(String::new())
    }

    fn t_theme(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        for (k, v) in &a {
            if k == "class" || k.starts_with("data-") || MOTION.contains(&k.as_str()) || k == "split" {
                continue;
            }
            if matches!(v, Value::Undef | Value::Bool(true)) || matches!(v, Value::Str(s) if s.is_empty()) {
                continue;
            }
            match self.theme.iter_mut().find(|(n, _)| n == k) {
                Some(slot) => slot.1 = v.clone(),
                None => self.theme.push((k.clone(), v.clone())),
            }
        }
        Ok(String::new())
    }

    fn t_font(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !attr_get(&a, "src").truthy() {
            return Err(fail_diag("font", "needs src", None, None));
        }
        self.fonts.push(Font { src: attr_get(&a, "src"), weight: attr_get(&a, "weight"), family: attr_get(&a, "family"), style: attr_get(&a, "style") });
        Ok(String::new())
    }

    fn collect_seo(&mut self, el: El, scope: &Scope, tag: &str) -> CR<String> {
        let raw = self.raw(el)?;
        let mut a: Attrs = vec![];
        for (k, v) in raw.iter() {
            let val = if k == "jsonld" || k == "json-ld" { v_str(v) } else { self.val(v, scope)? };
            match a.iter_mut().find(|(n, _)| n == k) {
                Some(slot) => slot.1 = val,
                None => a.push((k.clone(), val)),
            }
        }
        let description = attr_get(&a, "description");
        let image = if attr_get(&a, "image").truthy() { attr_get(&a, "image") } else { attr_get(&a, "og-image") };
        let canonical = if attr_get(&a, "url").truthy() { attr_get(&a, "url") } else { attr_get(&a, "canonical") };
        let title = attr_get(&a, "title");
        let jsonld_raw = {
            let j = attr_get(&a, "jsonld");
            if j.truthy() { j } else { attr_get(&a, "json-ld") }
        };
        let jsonld_v = if jsonld_raw.truthy() { jsonld_raw } else {
            let t = text_of_el(self, el);
            if t.is_empty() { Value::Undef } else { v_str(&t) }
        };
        if !description.truthy() && !image.truthy() && !canonical.truthy() && !jsonld_v.truthy() {
            return self.fail(tag, "needs description, image (or og-image), url (or canonical), or jsonld", None, None);
        }
        if !matches!(description, Value::Undef) {
            self.seo.description = Some(description);
        }
        if !matches!(image, Value::Undef) {
            self.seo.image = Some(image);
        }
        if !matches!(canonical, Value::Undef) {
            self.seo.canonical = Some(canonical);
        }
        if !matches!(title, Value::Undef) {
            self.seo.title = Some(title);
        }
        if !matches!(jsonld_v, Value::Undef) {
            let s = crate::value::trim(&to_str(&jsonld_v)?).to_string();
            if !s.is_empty() {
                self.seo.jsonld = Some(s);
            }
        }
        Ok(String::new())
    }

    fn t_line(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !eval_num(&attr_get(&a, "max"))?.is_normal_or_nonzero() {
            return self.fail("line", "needs max (the value at the top of the chart)", None, None);
        }
        let pts = self.element_children_named(el, "point");
        if pts.len() < 2 {
            return self.fail("line", "needs at least two <point value> children", None, None);
        }
        let rest_kids: Vec<usize> = self.docs[el.0].nodes[el.1].kids.iter().copied().filter(|&k| !self.docs[el.0].is_named(k, "point")).collect();
        let unit = if attr_get(&a, "unit").truthy() { format!(" {}", vstr(&attr_get(&a, "unit"))?) } else { String::new() };
        let mut vals = vec![];
        for &p in &pts {
            let raw = self.raw((el.0, p))?;
            let v = match raw.iter().find(|(k, _)| k == "value") {
                Some((_, v)) => self.val(v, scope)?,
                None => Value::Undef,
            };
            let bad = match &v {
                Value::Undef => true,
                Value::Str(s) => s.is_empty() || str_to_num(s).is_nan(),
                other => eval_num(other)?.is_nan(),
            };
            if bad {
                return self.fail("point", &format!("\"{}\" needs a numeric value", self.text_el((el.0, p))), None, None);
            }
            vals.push(eval_num(&v)?);
        }
        let label = if attr_get(&a, "label").truthy() {
            vstr(&attr_get(&a, "label"))?
        } else {
            let parts: Vec<String> = pts.iter().enumerate().map(|(i, &p)| format!("{}, {}{}", self.text_el((el.0, p)), num_to_string(vals[i]), unit)).collect();
            format!("Line chart: {}.", parts.join(". "))
        };
        let n = pts.len();
        let max = eval_num(&attr_get(&a, "max"))?;
        let coords: Vec<String> = vals.iter().enumerate().map(|(i, v)| format!("{},{}", num_to_string((i as f64 / (n - 1) as f64) * 100.0), num_to_string(100.0 - (v / max) * 100.0))).collect();
        let mut pts_html = String::new();
        for (i, &p) in pts.iter().enumerate() {
            let kk = self.kids_of((el.0, p));
            let lbl = self.kids(el.0, &kk, scope)?;
            pts_html.push_str(&format!(
                "<div class=\"line-pt\"{}{}><span class=\"line-val\"><b>0</b>{}</span><span class=\"line-label\">{}</span></div>",
                attr("data-value", &Value::Num(vals[i]))?,
                attr_s_pair("style", &format!("--i:{};--n:{}", i, n)),
                esc_s(&unit),
                lbl
            ));
        }
        let rest = self.kids(el.0, &rest_kids, scope)?;
        let pass = without(&a, &["max", "unit", "label", "length", "id"]);
        let len = pct_or(&attr_get(&a, "length"), "120")?;
        Ok(format!(
            "<section{}{} data-line data-pin{}{}><div class=\"line-inner\"><div class=\"line-chart\" role=\"img\"{}><svg class=\"line-svg\" viewBox=\"0 0 100 100\" preserveAspectRatio=\"none\" aria-hidden=\"true\"><polyline class=\"line-path\" fill=\"none\" points=\"{}\" pathLength=\"1\" /></svg><div class=\"line-points\">{}</div></div>{}</div></section>",
            attr("id", &attr_get(&a, "id"))?,
            extra(&pass, "reel-line")?,
            attr("data-length", &len)?,
            attr("data-max", &attr_get(&a, "max"))?,
            attr("aria-label", &v_str(&label))?,
            coords.join(" "),
            pts_html,
            rest
        ))
    }

    fn t_compare(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !eval_num(&attr_get(&a, "max"))?.is_normal_or_nonzero() {
            return self.fail("compare", "needs max (the value of a full-height side)", None, None);
        }
        let sides = self.element_children_named(el, "side");
        if sides.len() != 2 {
            return self.fail("compare", "needs exactly two <side value> children", None, None);
        }
        let rest_kids: Vec<usize> = self.docs[el.0].nodes[el.1].kids.iter().copied().filter(|&k| !self.docs[el.0].is_named(k, "side")).collect();
        let unit = if attr_get(&a, "unit").truthy() { format!(" {}", vstr(&attr_get(&a, "unit"))?) } else { String::new() };
        let mut vals = vec![];
        for &s in &sides {
            let raw = self.raw((el.0, s))?;
            let v = match raw.iter().find(|(k, _)| k == "value") {
                Some((_, v)) => self.val(v, scope)?,
                None => Value::Undef,
            };
            let bad = match &v {
                Value::Undef => true,
                Value::Str(st) => st.is_empty() || str_to_num(st).is_nan(),
                other => eval_num(other)?.is_nan(),
            };
            if bad {
                return self.fail("side", &format!("\"{}\" needs a numeric value", self.text_el((el.0, s))), None, None);
            }
            vals.push(Value::Num(eval_num(&v)?));
        }
        let label = if attr_get(&a, "label").truthy() {
            vstr(&attr_get(&a, "label"))?
        } else {
            let parts: Vec<String> = sides.iter().enumerate().map(|(i, &s)| Ok(format!("{}, {}{}", self.text_el((el.0, s)), to_str(&vals[i])?, unit))).collect::<CR<_>>()?;
            format!("Comparison: {}.", parts.join(". "))
        };
        let mut sides_html = String::new();
        for (i, &s) in sides.iter().enumerate() {
            let kk = self.kids_of((el.0, s));
            let lbl = self.kids(el.0, &kk, scope)?;
            sides_html.push_str(&format!(
                "<div class=\"compare-side\"{}><span class=\"compare-val\"><b>0</b>{}</span><span class=\"compare-fill\"></span><span class=\"compare-label\">{}</span></div>",
                attr("data-value", &vals[i])?,
                esc_s(&unit),
                lbl
            ));
        }
        let rest = self.kids(el.0, &rest_kids, scope)?;
        let pass = without(&a, &["max", "unit", "label", "length", "id"]);
        let len = pct_or(&attr_get(&a, "length"), "120")?;
        Ok(format!(
            "<section{}{} data-compare data-pin{}{}><div class=\"compare-inner\"><div class=\"compare-sides\" role=\"img\"{}>{}</div>{}</div></section>",
            attr("id", &attr_get(&a, "id"))?,
            extra(&pass, "compare")?,
            attr("data-length", &len)?,
            attr("data-max", &attr_get(&a, "max"))?,
            attr("aria-label", &v_str(&label))?,
            sides_html,
            rest
        ))
    }

    fn t_form(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !defined(&a, "whatsapp") {
            return Ok(self.element(el.0, el.1, scope)?);
        }
        let digits = digits_of(&attr_get(&a, "whatsapp"))?;
        if digits.is_empty() {
            return self.fail("form", "needs whatsapp=\"60...\" with digits", Some(el), Some("add whatsapp=\"60123456789\""));
        }
        let pass = without(&a, &["whatsapp", "submit"]);
        let kids = self.kids_of(el);
        let inner = self.kids(el.0, &kids, scope)?;
        let submit = if attr_get(&a, "submit").truthy() { vstr(&attr_get(&a, "submit"))? } else { "Send on WhatsApp".into() };
        Ok(format!("<form{}{} novalidate>{}<button type=\"submit\" class=\"reel-form-submit\">{}</button></form>", extra(&pass, "reel-form")?, attr("data-whatsapp", &v_str(&digits))?, inner, esc_s(&submit)))
    }

    fn t_field(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        if !attr_get(&a, "name").truthy() {
            return self.fail("field", "needs name", Some(el), Some("add name=\"message\""));
        }
        let name = vstr(&attr_get(&a, "name"))?;
        let id = if attr_get(&a, "id").truthy() {
            attr_get(&a, "id")
        } else {
            let safe: String = name.chars().flat_map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { vec![c] } else { vec!['-'; c.len_utf16()] }).collect();
            v_str(&format!("reel-field-{}", safe))
        };
        let ty = if attr_get(&a, "type").truthy() { attr_get(&a, "type") } else { v_str("text") };
        let mut common = format!("{}{}{}", attr("id", &id)?, attr("name", &attr_get(&a, "name"))?, attr("placeholder", &attr_get(&a, "placeholder"))?);
        if defined(&a, "required") {
            common.push_str(" required");
        }
        let control = if matches!(&ty, Value::Str(s) if &**s == "textarea") {
            let rows = if attr_get(&a, "rows").truthy() { attr_get(&a, "rows") } else { Value::Num(4.0) };
            let kids = self.kids_of(el);
            let inner = self.kids(el.0, &kids, scope)?;
            format!("<textarea{}{}>{}</textarea>", common, attr("rows", &rows)?, inner)
        } else {
            format!("<input{}{}{} />", attr("type", &ty)?, common, attr("value", &attr_get(&a, "value"))?)
        };
        let label = match attr_get(&a, "label") {
            Value::Undef | Value::Null => attr_get(&a, "name"),
            l => l,
        };
        let cls = vec![("class".to_string(), attr_get(&a, "class"))];
        Ok(format!("<div{}><label{}>{}</label>{}</div>", extra(&cls, "reel-field")?, attr("for", &id)?, esc_s(&vstr(&label)?), control))
    }

    fn t_menu(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let pass = without(&a, &["label"]);
        let label = if attr_get(&a, "label").truthy() { attr_get(&a, "label") } else { v_str("Menu") };
        let id = if attr_get(&a, "id").truthy() { attr_get(&a, "id") } else { v_str("reel-menu") };
        let kids = self.kids_of(el);
        let inner = self.kids(el.0, &kids, scope)?;
        let label_s = vstr(&label)?;
        Ok(format!(
            "<div{} data-menu><button type=\"button\" class=\"menu-btn\" aria-expanded=\"false\"{}{}>{}</button><div{} class=\"menu-panel\" hidden><nav aria-label=\"{}\">{}</nav></div></div>",
            extra(&pass, "reel-menu")?,
            attr("aria-controls", &id)?,
            attr("aria-label", &label)?,
            esc_s(&label_s),
            attr("id", &id)?,
            esc_s(&label_s),
            inner
        ))
    }

    fn t_cursor(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        Ok(format!("<div{} data-cursor aria-hidden=\"true\"></div>", extra(&a, "reel-cursor")?))
    }

    fn t_magnetic(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let pass = without(&a, &["strength"]);
        let kids = self.kids_of(el);
        let inner = self.kids(el.0, &kids, scope)?;
        Ok(format!("<div{} data-magnetic{}>{}</div>", extra(&pass, "reel-magnetic")?, attr("data-strength", &attr_get(&a, "strength"))?, inner))
    }

    fn t_hover(&mut self, el: El, scope: &Scope) -> CR<String> {
        let a = self.a(el, scope)?;
        let pass = without(&a, &["scale"]);
        let kids = self.kids_of(el);
        let inner = self.kids(el.0, &kids, scope)?;
        Ok(format!("<div{} data-hover{}>{}</div>", extra(&pass, "reel-hover")?, attr("data-scale", &attr_get(&a, "scale"))?, inner))
    }
}

trait NonZeroish {
    fn is_normal_or_nonzero(&self) -> bool;
}

impl NonZeroish for f64 {
    /// `+x` truthy: not 0 and not NaN
    fn is_normal_or_nonzero(&self) -> bool {
        !(*self == 0.0 || self.is_nan())
    }
}
