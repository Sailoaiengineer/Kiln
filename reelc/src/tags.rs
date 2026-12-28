//! The Reel tags (compile.js `tags`): each one turns its element into HTML, appended to the output buffer.
//! One function per tag. To add a tag: write its function and add one line to TAGS.
use crate::compile::*;
use crate::eval::Scope;
use crate::json;
use crate::html::Doc;
use crate::value::*;
use crate::{Diag, MAX_OUTPUT};
use std::rc::Rc;

type El = (usize, usize);
pub type TagFn = fn(&mut Compiler, El, &Scope, &mut String) -> CR<()>;

/// Every Reel tag and its function. Names that are HTML tags are listed in HTML_TAGS (no function).
const TAGS: &[(&str, TagFn)] = &[
    ("component", t_nothing), ("import", t_import), ("snap", t_nothing),
    ("each", t_each), ("slot", t_slot), ("when", t_when), ("step", t_step), ("horizontal", t_horizontal),
    ("clip", t_clip), ("ride", t_ride), ("beat", t_beat), ("section", t_section), ("scramble", t_scramble),
    ("count", t_count), ("marquee", t_marquee), ("stack", t_stack), ("progress", t_progress), ("video", t_video),
    ("still", t_still), ("image", t_image), ("audio", t_audio), ("model", t_model), ("camera", t_camera),
    ("haze", t_haze), ("fog", t_fog), ("lightrays", t_lightrays), ("grain", t_grain), ("bloom", t_bloom), ("vignette", t_vignette),
    ("shader", t_shader), ("bars", t_bars), ("facts", t_facts), ("fact", t_fact), ("end", t_end), ("light", t_light), ("cta", t_cta),
    ("fine", t_fine), ("nav", t_nav), ("dust", t_dust), ("theme", t_theme), ("font", t_font), ("meta", t_meta), ("seo", t_seo),
    ("line", t_line), ("compare", t_compare), ("form", t_form), ("field", t_field), ("menu", t_menu), ("footer", t_footer),
    ("loader", t_loader), ("intro", t_intro), ("cursor", t_cursor), ("magnetic", t_magnetic), ("hover", t_hover),
    ("scene", t_scene), ("mesh", t_mesh), ("group", t_group), ("lamp", t_lamp), ("particles", t_particles), ("ground", t_ground), ("key", t_key),
];

/// The tags that pass the enclosing 3D node on to their children (each, when, key); every other tag starts none.
pub fn keeps_node(name: &str) -> bool {
    matches!(name, "each" | "when" | "key")
}

type Table = NameMap<&'static str, Option<TagFn>>;

fn table() -> &'static Table {
    static TABLE: std::sync::OnceLock<Table> = std::sync::OnceLock::new();
    TABLE.get_or_init(|| {
        let mut m = Table::default();
        for &n in HTML_TAGS {
            m.insert(n, None);
        }
        for &(n, f) in TAGS {
            m.insert(n, Some(f));
        }
        m
    })
}

/// One lookup per element: None for a name that is not known, Some(None) for an HTML tag,
/// Some(Some(f)) for a Reel tag handled by f.
pub fn lookup(name: &str) -> Option<Option<TagFn>> {
    table().get(name).copied()
}

/// The names compile.js's `tags` object handles (component and import are handled as tags too).
pub fn is_handled_tag(name: &str) -> bool {
    matches!(lookup(name), Some(Some(_)))
}

fn defined(a: &[(&str, Value)], k: &str) -> bool {
    !matches!(attr_get(a, k), Value::Undef)
}

fn v_str(s: &str) -> Value {
    Value::Str(JsStr::from(s))
}

/// a copy of the attributes without the given names
fn without<'r>(a: &[(&'r str, Value)], keys: &[&str]) -> Attrs<'r> {
    a.iter().filter(|(k, _)| !keys.contains(k)).cloned().collect()
}

/// pct(v) || default: String(v ?? '').replace('%', ''), the default when empty
fn pct_or(v: &Value, default: &str) -> CR<Value> {
    let s = vstr(v)?.replacen('%', "", 1);
    Ok(v_str(if s.is_empty() { default } else { &s }))
}

fn eval_num(v: &Value) -> CR<f64> {
    crate::eval::to_number(v).map_err(|e| ex_diag(*e, None))
}

/// extra(a, cls): class, data-* and motion attributes that pass through
fn extra(out: &mut String, a: &[(&str, Value)], cls: &str) -> CR<()> {
    let class_v = attr_get(a, "class");
    if !cls.is_empty() {
        out.push_str(" class=\"");
        esc_into(out, cls);
        if class_v.truthy() {
            out.push(' ');
            esc_into(out, &vstr(&class_v)?);
        }
        out.push('"');
    } else if class_v.truthy() {
        let c = vstr(&class_v)?;
        if !c.is_empty() {
            attr_str_write(out, "", "class", &c);
        }
    }
    let moving = defined(a, "from") || defined(a, "to");
    for &(k, ref v) in a {
        if k.starts_with("data-") {
            attr_write_bare(out, "", k, v)?;
        } else if moving && MOTION.contains(&k) && k != "at" {
            attr_write_bare(out, "data-", k, v)?;
        }
    }
    if attr_get(a, "split").truthy() {
        attr_write(out, "", "data-split", &attr_get(a, "split"))?;
    }
    Ok(())
}

/// data(a, keys): optional tag attributes -> data-*; a bare one becomes a bare data attribute
fn data(out: &mut String, a: &[(&str, Value)], keys: &[&str]) -> CR<()> {
    for k in keys {
        attr_write_bare(out, "data-", k, &attr_get(a, k))?;
    }
    Ok(())
}

/// feather="0.05": the canvas fades into the page on all sides (bare feather = 0.05)
fn feather(out: &mut String, a: &[(&str, Value)]) -> CR<()> {
    let f = attr_get(a, "feather");
    if matches!(f, Value::Undef) {
        return Ok(());
    }
    let n = eval_num(&f)?;
    let n = if n.is_nan() || n == 0.0 { 0.05 } else { n };
    let v = n.max(0.0).min(0.5) * 100.0;
    attr_str_write(out, "", "style", &format!("--feather: {}%", num_to_string(v)));
    Ok(())
}

fn seq_data(out: &mut String, a: &[(&str, Value)]) -> CR<()> {
    data(out, a, &["fy", "phone-fx", "phone-fy", "grade", "blend", "scrub", "out", "bg"])?;
    attr_write_bare(out, "", "data-clip-bloom", &attr_get(a, "bloom"))?;
    attr_write(out, "", "data-clip-bloom-threshold", &attr_get(a, "bloom-threshold"))?;
    attr_write_bare(out, "", "data-clip-halation", &attr_get(a, "halation"))?;
    attr_write_bare(out, "", "data-clip-grain", &attr_get(a, "grain"))?;
    attr_write_bare(out, "", "data-motion-blur", &attr_get(a, "blur"))?;
    Ok(())
}

/// digits of a whatsapp number: String(v).replace(/\D/g, '')
fn digits_of(v: &Value) -> CR<String> {
    Ok(vstr(v)?.chars().filter(|c| c.is_ascii_digit()).collect())
}

fn external(href: &Value) -> CR<bool> {
    let s = if href.truthy() { vstr(href)? } else { String::new() };
    Ok(s.starts_with("http:") || s.starts_with("https:"))
}

fn link_attrs(out: &mut String, href: &Value) -> CR<()> {
    attr_write(out, "", "href", href)?;
    if external(href)? {
        out.push_str(" target=\"_blank\" rel=\"noopener\"");
    }
    Ok(())
}

/// " unit" when the unit attribute is set, else nothing
fn unit_of(a: &[(&str, Value)]) -> CR<String> {
    let u = attr_get(a, "unit");
    Ok(if u.truthy() { format!(" {}", vstr(&u)?) } else { String::new() })
}

/// The value of a bars/line/compare child: its value attribute evaluated, or undefined
fn child_value(c: &mut Compiler, raw: &[(String, String)], scope: &Scope) -> CR<Value> {
    match raw_get(raw, "value") {
        Some(v) => c.val(v, scope),
        None => Ok(Value::Undef),
    }
}

/// A value that is not a number (undefined, an empty or non-numeric string, or NaN)
fn not_numeric(v: &Value) -> CR<bool> {
    Ok(match v {
        Value::Undef => true,
        Value::Str(s) => s.is_empty() || str_to_num(s).is_nan(),
        other => eval_num(other)?.is_nan(),
    })
}

/// Renders the children of el into out
fn children(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let d = Rc::clone(&c.docs[el.0]);
    c.kids(el.0, d.kids(el.1), scope, out)
}

/// The children of el that are elements named `name`, in order
fn named_kids(d: &Doc, el: El, name: &str) -> Vec<usize> {
    d.kids(el.1).iter().copied().filter(|&k| d.is_named(k, name)).collect()
}

/// The children of el that are not elements named `name`, in order
fn other_kids(d: &Doc, el: El, name: &str) -> Vec<usize> {
    d.kids(el.1).iter().copied().filter(|&k| !d.is_named(k, name)).collect()
}

/// The first <snap> at any depth (document order)
fn find_snap(d: &Doc, n: usize) -> Option<usize> {
    for &k in d.kids(n) {
        if !d.is_elem(k) {
            continue;
        }
        if d.is_named(k, "snap") {
            return Some(k);
        }
        if let Some(deep) = find_snap(d, k) {
            return Some(deep);
        }
    }
    None
}

/// snapBits: the data-snap attributes of a clip or section, as text (empty when there are none)
fn snap_bits(c: &mut Compiler, el: El, scope: &Scope, a: &[(&str, Value)]) -> CR<String> {
    let d = Rc::clone(&c.docs[el.0]);
    let snap = attr_get(a, "snap");
    let explicit = defined(a, "snap") && !matches!(&snap, Value::Bool(true)) && !matches!(&snap, Value::Str(s) if s.is_empty());
    let child = if explicit { None } else { find_snap(&d, el.1) };
    if !defined(a, "snap") && child.is_none() {
        return Ok(String::new());
    }
    let pts = if explicit {
        snap
    } else if let Some(ch) = child {
        let raw = c.raw_attrs((el.0, ch));
        match raw_get(&raw, "points") {
            Some(v) => c.val(v, scope)?,
            None => Value::Undef,
        }
    } else {
        Value::Undef
    };
    let mut bits = String::from(" data-snap");
    if !matches!(pts, Value::Undef | Value::Bool(true)) && !matches!(&pts, Value::Str(s) if s.is_empty()) {
        attr_write(&mut bits, "", "data-snap-points", &pts)?;
    }
    Ok(bits)
}

/// A tag that is a wrapper around its children with the given class and fixed extra attributes
fn simple(c: &mut Compiler, el: El, scope: &Scope, out: &mut String, tag: &str, cls: &str, bits: &str) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    out.push('<');
    out.push_str(tag);
    extra(out, &a, cls)?;
    out.push_str(bits);
    out.push('>');
    children(c, el, scope, out)?;
    out.push_str("</");
    out.push_str(tag);
    out.push('>');
    Ok(())
}

/// component, import and snap: nothing is rendered where they stand
fn t_nothing(_: &mut Compiler, _: El, _: &Scope, _: &mut String) -> CR<()> {
    Ok(())
}

/// each: the children once per item of the list, with the item and its index in scope
fn t_each(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let get = |k: &str| raw_get(&raw, k).filter(|s| !s.is_empty());
    let (Some(inn), Some(as_)) = (get("in"), get("as")) else {
        return c.fail("each", "needs in=\"expression\" and as=\"name\"", Some(el), None);
    };
    let index_name = get("index").unwrap_or("index");
    let list = c.ev(inn, scope)?;
    let Value::Arr(items) = list else {
        return c.fail("each", &format!("in=\"{}\" is not a list", inn), Some(el), Some("in= must evaluate to an array"));
    };
    let items: Vec<Value> = items.borrow().clone();
    let d = Rc::clone(&c.docs[el.0]);
    let mut s2 = scope.clone();
    for (i, item) in items.into_iter().enumerate() {
        c.tick()?;
        c.bind(&mut s2, as_, item);
        c.bind(&mut s2, index_name, Value::Num(i as f64));
        c.kids(el.0, d.kids(el.1), &s2, out)?;
        if out.len() > MAX_OUTPUT {
            return Err(output_limit());
        }
    }
    Ok(())
}

/// slot: the children of the component use that this <slot/> stands for
fn t_slot(_: &mut Compiler, _: El, scope: &Scope, out: &mut String) -> CR<()> {
    if let Some((_, Value::Str(s))) = scope.iter().rev().find(|(k, _)| &**k == "__slot") {
        out.push_str(s);
    }
    Ok(())
}

/// when: the children for one kind of screen (phone, desktop, motion or reduced)
fn t_when(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let Some(k) = ["phone", "desktop", "motion", "reduced"].iter().find(|k| raw.iter().any(|(n, _)| n == **k)) else {
        return c.fail("when", "needs phone, desktop, motion or reduced", Some(el), None);
    };
    out.push_str("<div class=\"when-");
    out.push_str(k);
    out.push_str("\">");
    children(c, el, scope, out)?;
    out.push_str("</div>");
    Ok(())
}

/// step: one scroll step of a pinned section (at="0..1")
fn t_step(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    if !defined(&a, "at") {
        return c.fail("step", "needs at=\"0..1\"", Some(el), Some("add at=\"0\" through at=\"1\""));
    }
    out.push_str("<div");
    extra(out, &a, "step")?;
    attr_write(out, "", "data-at", &attr_get(&a, "at"))?;
    out.push('>');
    children(c, el, scope, out)?;
    out.push_str("</div>");
    Ok(())
}

/// horizontal: a sideways scroll section
fn t_horizontal(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    out.push_str("<div");
    extra(out, &a, "")?;
    out.push_str(" data-horizontal");
    data(out, &a, &["tilt", "scrub"])?;
    out.push('>');
    children(c, el, scope, out)?;
    out.push_str("</div>");
    Ok(())
}

fn t_clip(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    clip(c, el, scope, out, false)
}

fn t_ride(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    clip(c, el, scope, out, true)
}

/// clip and ride: a frame sequence pinned to the scroll (ride also takes anchors)
fn clip(c: &mut Compiler, el: El, scope: &Scope, out: &mut String, ride: bool) -> CR<()> {
    let tag = if ride { "ride" } else { "clip" };
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    let id = if attr_get(&a, "id").truthy() { attr_get(&a, "id") } else { attr_get(&a, "seq") };
    if !id.truthy() {
        let fix = if ride { "add id=\"film\" or seq=\"film\"" } else { "add id=\"hero\" or seq=\"hero\"" };
        return c.fail(tag, "needs id or seq", Some(el), Some(fix));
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
        if let Some(count) = c.env.frame_count(&seq_s) {
            frames = Value::Num(count as f64);
        }
        if !frames.truthy() {
            let seq_t = vstr(&seq)?;
            return c.fail(tag, &format!("no frames for \"{}\": run  reel frames <clip.mp4> {}", seq_t, seq_t), Some(el), None);
        }
    }
    c.clips.push(Clip { id: id.clone(), seq: seq.clone(), frames: frames.clone(), alt: attr_get(&a, "alt"), src: attr_get(&a, "src") });
    let snap = snap_bits(c, el, scope, &a)?;
    out.push_str("<section");
    attr_write(out, "", "id", &id)?;
    extra(out, &a, "seq pinned")?;
    if ride {
        out.push_str(" data-ride");
    }
    out.push_str(" data-pin");
    attr_write(out, "", "data-seq", &seq)?;
    attr_write(out, "", "data-frames", &frames)?;
    if ride {
        attr_write(out, "", "data-anchors", &attr_get(&a, "anchors"))?;
    }
    attr_write(out, "", "data-length", &pct_or(&attr_get(&a, "length"), "250")?)?;
    attr_write(out, "", "data-fx", &attr_get(&a, "fx"))?;
    attr_write(out, "", "data-phone-scale", &attr_get(&a, "phone-scale"))?;
    seq_data(out, &a)?;
    out.push_str(&snap);
    out.push('>');
    out.push_str("<canvas class=\"seq-cv\"");
    attr_write(out, "", "aria-label", &attr_get(&a, "alt"))?;
    feather(out, &a)?;
    out.push_str("></canvas>");
    children(c, el, scope, out)?;
    if defined(&a, "cue") {
        let cv = attr_get(&a, "cue");
        let cs = if cv.truthy() { vstr(&cv)? } else { "Scroll".into() };
        out.push_str("<p class=\"scroll-cue\" aria-hidden=\"true\">");
        esc_into(out, &cs);
        out.push_str("</p>");
    }
    out.push_str("</section>");
    Ok(())
}

/// beat: a caption on the scroll (pos="right" or "bottom-left")
fn t_beat(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    let pos_v = if attr_get(&a, "pos").truthy() { attr_get(&a, "pos") } else { v_str("right") };
    let pos = match &pos_v {
        Value::Str(s) if &**s == "bottom-left" => "bl",
        Value::Str(s) if &**s == "right" => "r",
        _ => {
            let shown = vstr(&pos_v)?;
            return c.fail("beat", &format!("pos=\"{}\" must be bottom-left or right", shown), Some(el), Some("use pos=\"bottom-left\" or pos=\"right\""));
        }
    };
    out.push_str("<div");
    extra(out, &a, &format!("beat beat-{}", pos))?;
    attr_write(out, "", "data-at", &attr_get(&a, "at"))?;
    out.push('>');
    children(c, el, scope, out)?;
    out.push_str("</div>");
    Ok(())
}

/// section: a plain section, or a pinned one with pin
fn t_section(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    let snap = snap_bits(c, el, scope, &a)?;
    if !raw.iter().any(|(k, _)| k == "pin") {
        if snap.is_empty() {
            return c.element(el.0, el.1, scope, out);
        }
        let moving = defined(&a, "from") || defined(&a, "to") || defined(&a, "parallax");
        out.push_str("<section");
        for (k, v) in raw.iter() {
            if k == "snap" || k == "split" {
                continue;
            }
            let pfx = if moving && MOTION.contains(&k.as_str()) { "data-" } else { "" };
            if v.is_empty() {
                attr_write(out, pfx, k, &Value::Bool(true))?;
            } else if !v.contains('{') {
                attr_str_write(out, pfx, k, v);
            } else {
                let val = c.val(v, scope)?;
                attr_write(out, pfx, k, &val)?;
            }
        }
        if attr_get(&a, "split").truthy() {
            attr_write(out, "", "data-split", &attr_get(&a, "split"))?;
        }
        out.push_str(&snap);
        out.push('>');
        children(c, el, scope, out)?;
        out.push_str("</section>");
        return Ok(());
    }
    let len = pct_or(&attr_get(&a, "length"), "150")?;
    out.push_str("<section");
    attr_write(out, "", "id", &attr_get(&a, "id"))?;
    extra(out, &a, "pinned")?;
    out.push_str(" data-pin");
    attr_write(out, "", "data-length", &len)?;
    data(out, &a, &["scrub", "out", "bg"])?;
    out.push_str(&snap);
    out.push('>');
    children(c, el, scope, out)?;
    out.push_str("</section>");
    Ok(())
}

/// scramble: text that scrambles into place (needs text inside)
fn t_scramble(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    let pass = without(&a, &["at", "chars", "dur"]);
    out.push_str("<span");
    extra(out, &pass, "scramble")?;
    out.push_str(" data-scramble");
    attr_write(out, "", "data-at", &attr_get(&a, "at"))?;
    attr_write(out, "", "data-chars", &attr_get(&a, "chars"))?;
    attr_write(out, "", "data-dur", &attr_get(&a, "dur"))?;
    out.push('>');
    let start = out.len();
    children(c, el, scope, out)?;
    if trim_tail(out, start) {
        return c.fail("scramble", "needs text", Some(el), Some("put the words to scramble inside the tag"));
    }
    out.push_str("</span>");
    Ok(())
}

/// count: a number that counts up to `to`
fn t_count(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    let to = attr_get(&a, "to");
    if matches!(to, Value::Undef) || matches!(&to, Value::Str(s) if s.is_empty()) {
        return c.fail("count", "needs to", Some(el), Some("add to=\"100\" (and optionally source=\"…\" for the real figure)"));
    }
    let from = match attr_get(&a, "from") {
        Value::Undef | Value::Null => v_str("0"),
        v => v,
    };
    let pass = without(&a, &["from", "to", "source", "dur", "at"]);
    let from_s = vstr(&from)?;
    out.push_str("<span");
    extra(out, &pass, "count")?;
    attr_write(out, "", "data-to", &to)?;
    attr_write(out, "", "data-from", &from)?;
    attr_write(out, "", "data-source", &attr_get(&a, "source"))?;
    attr_write(out, "", "data-dur", &attr_get(&a, "dur"))?;
    attr_write(out, "", "data-at", &attr_get(&a, "at"))?;
    out.push('>');
    esc_into(out, &from_s);
    out.push_str("</span>");
    Ok(())
}

/// marquee: children that scroll sideways
fn t_marquee(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    let pass = without(&a, &["speed", "reverse"]);
    out.push_str("<div");
    extra(out, &pass, "marquee")?;
    out.push_str(" data-marquee");
    attr_write(out, "", "data-speed", &attr_get(&a, "speed"))?;
    if defined(&a, "reverse") {
        out.push_str(" data-reverse");
    }
    out.push('>');
    children(c, el, scope, out)?;
    out.push_str("</div>");
    Ok(())
}

fn t_stack(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    simple(c, el, scope, out, "div", "stack", " data-stack")
}

fn t_footer(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    simple(c, el, scope, out, "footer", "reel-footer", " data-footer")
}

fn t_loader(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    simple(c, el, scope, out, "div", "reel-loader", " data-loader aria-live=\"polite\" aria-busy=\"true\"")
}

fn t_intro(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    simple(c, el, scope, out, "div", "reel-intro", " data-intro")
}

fn t_fine(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    simple(c, el, scope, out, "p", "fine", "")
}

/// progress: a bar that fills as the page (or the element named by for) scrolls
fn t_progress(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    if !attr_get(&a, "for").truthy() {
        return c.fail("progress", "needs for=\"page|#id\"", Some(el), Some("add for=\"page\" or for=\"#hero\""));
    }
    let pass = without(&a, &["for"]);
    out.push_str("<div");
    extra(out, &pass, "progress")?;
    attr_write(out, "", "data-progress", &attr_get(&a, "for"))?;
    out.push_str(" role=\"progressbar\"></div>");
    Ok(())
}

fn t_video(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    if !attr_get(&a, "src").truthy() {
        return c.fail("video", "needs src", Some(el), Some("add src=\"/clip.mp4\""));
    }
    let pass = without(&a, &["src", "scrub", "muted", "loop", "playsinline"]);
    let scrub = defined(&a, "scrub");
    let inline = scrub || defined(&a, "playsinline");
    out.push_str("<video");
    extra(out, &pass, "reel-video")?;
    attr_write(out, "", "src", &attr_get(&a, "src"))?;
    if defined(&a, "muted") {
        out.push_str(" muted");
    }
    if defined(&a, "loop") {
        out.push_str(" loop");
    }
    if inline {
        out.push_str(" playsinline");
    }
    if scrub {
        out.push_str(" data-scrub");
    }
    out.push_str("></video>");
    Ok(())
}

/// still: a hover-free pair of images that cross-fade with the scroll
fn t_still(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    if !attr_get(&a, "start").truthy() || !attr_get(&a, "end").truthy() {
        return c.fail("still", "needs start and end", Some(el), Some("add start=\"/a.webp\" end=\"/b.webp\""));
    }
    let pass = without(&a, &["start", "end"]);
    out.push_str("<div");
    extra(out, &pass, "still")?;
    out.push_str(" data-still><img data-still=\"start\"");
    attr_write(out, "", "src", &attr_get(&a, "start"))?;
    out.push_str(" alt=\"\" /><img data-still=\"end\"");
    attr_write(out, "", "src", &attr_get(&a, "end"))?;
    out.push_str(" alt=\"\" /></div>");
    Ok(())
}

fn t_image(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    if !attr_get(&a, "src").truthy() {
        return c.fail("image", "needs src", Some(el), Some("add src=\"/photo.jpg\""));
    }
    if !defined(&a, "alt") {
        return c.fail("image", "needs alt", Some(el), Some("add alt=\"…\" describing the image"));
    }
    let pass = without(&a, &["src", "alt", "parallax", "depth"]);
    out.push_str("<img");
    extra(out, &pass, "reel-image")?;
    attr_write(out, "", "src", &attr_get(&a, "src"))?;
    attr_write(out, "", "alt", &attr_get(&a, "alt"))?;
    if defined(&a, "parallax") {
        attr_write_bare(out, "", "data-parallax", &attr_get(&a, "parallax"))?;
    }
    if defined(&a, "depth") {
        attr_write_bare(out, "", "data-depth", &attr_get(&a, "depth"))?;
    }
    out.push_str(" />");
    Ok(())
}

fn t_audio(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    if !attr_get(&a, "src").truthy() {
        return c.fail("audio", "needs src", Some(el), Some("add src=\"/sound.mp3\""));
    }
    let pass = without(&a, &["src", "scroll", "muted"]);
    out.push_str("<audio");
    extra(out, &pass, "reel-audio")?;
    attr_write(out, "", "src", &attr_get(&a, "src"))?;
    out.push_str(" muted");
    if defined(&a, "scroll") {
        out.push_str(" data-scroll-audio");
    }
    out.push_str("></audio>");
    Ok(())
}

/// model: a 3D model, with an optional <camera> child
fn t_model(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    if !attr_get(&a, "src").truthy() {
        return c.fail("model", "needs src", Some(el), Some("add src=\"/model.glb\""));
    }
    let d = Rc::clone(&c.docs[el.0]);
    let cam = d.kids(el.1).iter().copied().find(|&k| d.is_named(k, "camera"));
    let cam_raw = cam.map(|k| (k, c.raw_attrs((el.0, k))));
    let ca: Attrs = match &cam_raw {
        Some((k, r)) => {
            let ca = c.a((el.0, *k), scope, r)?;
            let p = attr_get(&ca, "path");
            if matches!(p, Value::Undef) || matches!(&p, Value::Str(s) if s.is_empty()) {
                return c.fail("camera", "needs path", Some((el.0, *k)), Some("add path=\"[[0,0,5],[0,0,0]]\" or path=\"cam.json\""));
            }
            ca
        }
        None => Vec::new(),
    };
    model_html(out, &a, &ca)
}

/// The markup of a <model> with the attributes a (and the camera ca)
fn model_html(out: &mut String, a: &[(&str, Value)], ca: &[(&str, Value)]) -> CR<()> {
    let pass = without(a, &["src", "hdri", "auto-rotate"]);
    out.push_str("<div");
    extra(out, &pass, "reel-model")?;
    out.push_str(" data-model");
    attr_write(out, "", "data-src", &attr_get(a, "src"))?;
    attr_write(out, "", "data-hdri", &attr_get(a, "hdri"))?;
    if defined(a, "auto-rotate") {
        out.push_str(" data-auto-rotate");
    }
    attr_write(out, "", "data-camera-path", &attr_get(ca, "path"))?;
    attr_write(out, "", "data-camera-target", &attr_get(ca, "target"))?;
    attr_write(out, "", "data-camera-fov", &attr_get(ca, "fov"))?;
    data(out, a, &["shadow", "clip", "exposure", "tone", "env-intensity", "poster"])?;
    attr_write_bare(out, "", "data-model-ao", &attr_get(a, "ao"))?;
    attr_write_bare(out, "", "data-model-bloom", &attr_get(a, "bloom"))?;
    out.push_str("><canvas></canvas></div>");
    Ok(())
}

/// camera outside a model is an error
fn t_camera(_: &mut Compiler, _: El, _: &Scope, _: &mut String) -> CR<()> {
    Err(Diag { message: "<camera>: must be inside <model>".into(), line: None, tag: Some("camera".into()), fix: None })
}

/// The canvas of a full-page effect (haze, fog, lightrays, grain, bloom, vignette)
fn fx(c: &mut Compiler, el: El, scope: &Scope, out: &mut String, kind: &str, keys: &[&str]) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    out.push_str("<div class=\"reel-fx\"><canvas");
    extra(out, &a, "")?;
    out.push_str(" data-");
    out.push_str(kind);
    data(out, &a, keys)?;
    out.push_str(" aria-hidden=\"true\"></canvas></div>");
    Ok(())
}

fn t_haze(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    fx(c, el, scope, out, "haze", &["color"])
}

fn t_fog(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    fx(c, el, scope, out, "fog", &["color"])
}

fn t_lightrays(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    fx(c, el, scope, out, "lightrays", &["source", "color", "intensity", "light"])
}

fn t_grain(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    fx(c, el, scope, out, "grain", &["amount"])
}

fn t_bloom(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    fx(c, el, scope, out, "bloom", &[])
}

fn t_vignette(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    fx(c, el, scope, out, "vignette", &["amount", "soft", "warm"])
}

/// shader: a full-page canvas running a GLSL fragment shader
fn t_shader(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    if !attr_get(&a, "src").truthy() {
        return c.fail("shader", "needs src", Some(el), Some("add src=\"/shader.glsl\" (or .frag)"));
    }
    let pass = without(&a, &["src"]);
    out.push_str("<div class=\"reel-fx\"><canvas");
    extra(out, &pass, "")?;
    out.push_str(" data-shader");
    attr_write(out, "", "data-src", &attr_get(&a, "src"))?;
    out.push_str(" aria-hidden=\"true\"></canvas></div>");
    Ok(())
}

/// bars: a bar chart of <bar value> children, with an accessible text label
fn t_bars(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    if !eval_num(&attr_get(&a, "max"))?.is_normal_or_nonzero() {
        return c.fail("bars", "needs max (the value of a full-height bar)", Some(el), Some("add max=\"320\""));
    }
    let d = Rc::clone(&c.docs[el.0]);
    let bars = named_kids(&d, el, "bar");
    let rest = other_kids(&d, el, "bar");
    let unit = unit_of(&a)?;
    let label = if attr_get(&a, "label").truthy() {
        vstr(&attr_get(&a, "label"))?
    } else {
        let mut parts = vec![];
        for &b in &bars {
            let raw = c.raw_attrs((el.0, b));
            let v = child_value(c, &raw, scope)?;
            parts.push(format!("{}, {}{}", text_of_el(c, (el.0, b)), to_str(&v)?, unit));
        }
        format!("Bar chart: {}.", parts.join(". "))
    };
    out.push_str("<section");
    attr_write(out, "", "id", &attr_get(&a, "id"))?;
    extra(out, &a, "")?;
    out.push_str(" data-pin");
    attr_write(out, "", "data-length", &pct_or(&attr_get(&a, "length"), "160")?)?;
    attr_write(out, "", "data-max", &attr_get(&a, "max"))?;
    out.push_str("><div class=\"bars-inner\">");
    if attr_get(&a, "kicker").truthy() {
        out.push_str("<p class=\"kicker\">");
        esc_into(out, &vstr(&attr_get(&a, "kicker"))?);
        out.push_str("</p>");
    }
    if attr_get(&a, "title").truthy() {
        out.push_str("<h2 class=\"title\">");
        esc_into(out, &vstr(&attr_get(&a, "title"))?);
        out.push_str("</h2>");
    }
    out.push_str("<div class=\"bars\" role=\"img\"");
    attr_str_write(out, "", "aria-label", &label);
    out.push('>');
    for &b in &bars {
        let raw = c.raw_attrs((el.0, b));
        let v = child_value(c, &raw, scope)?;
        if not_numeric(&v)? {
            return c.fail("bar", &format!("\"{}\" needs a numeric value", text_of_el(c, (el.0, b))), Some((el.0, b)), Some("add value=\"255\""));
        }
        out.push_str("<div class=\"bar");
        if raw_get(&raw, "now").is_some() {
            out.push_str(" bar-now");
        }
        out.push('"');
        attr_write(out, "", "data-value", &v)?;
        out.push_str("><span class=\"bar-val\"><b>0</b>");
        esc_into(out, &unit);
        out.push_str("</span><span class=\"bar-fill\"></span><span class=\"bar-label\">");
        children(c, (el.0, b), scope, out)?;
        out.push_str("</span></div>");
    }
    out.push_str("</div>");
    c.kids(el.0, &rest, scope, out)?;
    out.push_str("</div></section>");
    Ok(())
}

/// facts: a list of <fact value> items
fn t_facts(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    out.push_str("<ul");
    extra(out, &a, "facts")?;
    out.push('>');
    children(c, el, scope, out)?;
    out.push_str("</ul>");
    Ok(())
}

/// fact: one item of facts, the value in bold
fn t_fact(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let v = child_value(c, &raw, scope)?;
    out.push_str("<li><b>");
    esc_into(out, &vstr(&v)?);
    out.push_str("</b> ");
    let start = out.len();
    children(c, el, scope, out)?;
    trim_tail(out, start);
    out.push_str("</li>");
    Ok(())
}

/// end: the closing section of the page
fn t_end(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    out.push_str("<section");
    attr_write(out, "", "id", &attr_get(&a, "id"))?;
    extra(out, &a, "reel-end")?;
    out.push('>');
    children(c, el, scope, out)?;
    out.push_str("</section>");
    Ok(())
}

/// light: text that lights up word by word
fn t_light(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    let tag_v = if attr_get(&a, "as").truthy() { attr_get(&a, "as") } else { v_str("p") };
    let tag = vstr(&tag_v)?;
    let pass = without(&a, &["split", "as"]);
    let text = text_of_el(c, el);
    let v = c.val(&text, scope)?;
    let words = to_str(&v)?;
    out.push('<');
    out.push_str(&tag);
    extra(out, &pass, "light")?;
    out.push('>');
    for (i, w) in split_ws(&words).iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        out.push_str("<span>");
        esc_into(out, w);
        out.push_str("</span>");
    }
    out.push_str("</");
    out.push_str(&tag);
    out.push('>');
    Ok(())
}

/// cta: a call-to-action link (href, or whatsapp for a chat link)
fn t_cta(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    let href = if attr_get(&a, "whatsapp").truthy() {
        v_str(&format!("https://wa.me/{}", digits_of(&attr_get(&a, "whatsapp"))?))
    } else {
        attr_get(&a, "href")
    };
    if !href.truthy() {
        return c.fail("cta", "needs href or whatsapp", Some(el), Some("add href=\"https://…\" or whatsapp=\"+60…\""));
    }
    out.push_str("<a");
    extra(out, &a, "end-cta")?;
    link_attrs(out, &href)?;
    out.push('>');
    children(c, el, scope, out)?;
    out.push_str("</a>");
    Ok(())
}

/// nav: the page header. It is kept aside and printed at the top of the page (not where the tag stands).
fn t_nav(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw0 = c.raw_attrs(el);
    let a = c.a(el, scope, &raw0)?;
    let d = Rc::clone(&c.docs[el.0]);
    let logo = named_kids(&d, el, "logo").first().copied();
    if !defined(&a, "brand") && logo.is_none() {
        return c.element(el.0, el.1, scope, out);
    }
    let mut links = String::new();
    for &k in d.kids(el.1) {
        if !d.is_elem(k) || Some(k) == logo {
            continue;
        }
        if d.is_named(k, "a") {
            let raw = c.raw_attrs((el.0, k));
            let href = match raw_get(&raw, "href") {
                Some(v) => c.val(v, scope)?,
                None => Value::Undef,
            };
            links.push_str("<a");
            link_attrs(&mut links, &href)?;
            links.push('>');
            children(c, (el.0, k), scope, &mut links)?;
            links.push_str("</a>");
        } else {
            c.node(el.0, k, scope, &mut links)?;
        }
    }
    let brand = attr_get(&a, "brand");
    let mark = attr_get(&a, "mark");
    let label_base = {
        let b = if matches!(brand, Value::Undef | Value::Null) { String::new() } else { vstr(&brand)? };
        let m = if mark.truthy() { vstr(&mark)? } else { String::new() };
        trim(&format!("{} {}", b, m)).to_string()
    };
    let label_v = if attr_get(&a, "label").truthy() { vstr(&attr_get(&a, "label"))? } else { label_base };
    let label = format!("{}, back to top", label_v);
    let inner = match logo {
        Some(l) => {
            let mut s = String::new();
            children(c, (el.0, l), scope, &mut s)?;
            s
        }
        None => {
            let mut s = esc_s(&vstr(&brand)?);
            if mark.truthy() {
                s.push_str(" <span>");
                esc_into(&mut s, &vstr(&mark)?);
                s.push_str("</span>");
            }
            s
        }
    };
    let logo_cls = match logo {
        Some(l) => {
            let raw = c.raw_attrs((el.0, l));
            match raw_get(&raw, "class") {
                Some(cls) if !cls.is_empty() => format!(" {}", esc_s(cls)),
                _ => String::new(),
            }
        }
        None => String::new(),
    };
    let href = if attr_get(&a, "href").truthy() { attr_get(&a, "href") } else { v_str("#top") };
    let mut nav = String::from("<header");
    extra(&mut nav, &a, "nav")?;
    nav.push_str(">\n    <a class=\"logo");
    nav.push_str(&logo_cls);
    nav.push('"');
    attr_write(&mut nav, "", "href", &href)?;
    attr_str_write(&mut nav, "", "aria-label", &label);
    nav.push('>');
    nav.push_str(&inner);
    nav.push_str("</a>\n    <nav aria-label=\"Sections\">");
    nav.push_str(&links);
    nav.push_str("</nav>\n  </header>");
    c.nav = nav;
    Ok(())
}

/// dust: the floating dust canvas, kept aside like the nav
fn t_dust(c: &mut Compiler, el: El, scope: &Scope, _out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    let mut s = String::from("<canvas id=\"dust\" aria-hidden=\"true\"");
    attr_write(&mut s, "", "data-color", &attr_get(&a, "color"))?;
    attr_write(&mut s, "", "data-count", &attr_get(&a, "count"))?;
    attr_write(&mut s, "", "data-focus", &attr_get(&a, "focus"))?;
    attr_write(&mut s, "", "data-light", &attr_get(&a, "light"))?;
    s.push_str("></canvas>");
    c.dust = s;
    Ok(())
}

/// theme: colour and size variables for the page (the :root block)
fn t_theme(c: &mut Compiler, el: El, scope: &Scope, _out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    for &(k, ref v) in a.iter() {
        if k == "class" || k.starts_with("data-") || MOTION.contains(&k) || k == "split" {
            continue;
        }
        if matches!(v, Value::Undef | Value::Bool(true)) || matches!(v, Value::Str(s) if s.is_empty()) {
            continue;
        }
        match c.theme.iter_mut().find(|(n, _)| n == k) {
            Some(slot) => slot.1 = v.clone(),
            None => c.theme.push((k.to_string(), v.clone())),
        }
    }
    Ok(())
}

/// font: a web font to preload and declare
fn t_font(c: &mut Compiler, el: El, scope: &Scope, _out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    if !attr_get(&a, "src").truthy() {
        return Err(fail_diag("font", "needs src", None, None));
    }
    c.fonts.push(Font { src: attr_get(&a, "src"), weight: attr_get(&a, "weight"), family: attr_get(&a, "family"), style: attr_get(&a, "style") });
    Ok(())
}

fn t_meta(c: &mut Compiler, el: El, scope: &Scope, _out: &mut String) -> CR<()> {
    collect_seo(c, el, scope, "meta")
}

fn t_seo(c: &mut Compiler, el: El, scope: &Scope, _out: &mut String) -> CR<()> {
    collect_seo(c, el, scope, "seo")
}

/// meta and seo: page description, image, url, title and JSON-LD, kept for the page head
fn collect_seo(c: &mut Compiler, el: El, scope: &Scope, tag: &str) -> CR<()> {
    let raw = c.raw_attrs(el);
    let mut a: Attrs = vec![];
    for (k, v) in raw.iter() {
        let val = if k == "jsonld" || k == "json-ld" { v_str(v) } else { c.val(v, scope)? };
        match a.iter_mut().find(|(n, _)| *n == k.as_str()) {
            Some(slot) => slot.1 = val,
            None => a.push((k.as_str(), val)),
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
    let jsonld_v = if jsonld_raw.truthy() {
        jsonld_raw
    } else {
        let t = text_of_el(c, el);
        if t.is_empty() { Value::Undef } else { v_str(&t) }
    };
    if !description.truthy() && !image.truthy() && !canonical.truthy() && !jsonld_v.truthy() {
        return c.fail(tag, "needs description, image (or og-image), url (or canonical), or jsonld", None, None);
    }
    if !matches!(description, Value::Undef) {
        c.seo.description = Some(description);
    }
    if !matches!(image, Value::Undef) {
        c.seo.image = Some(image);
    }
    if !matches!(canonical, Value::Undef) {
        c.seo.canonical = Some(canonical);
    }
    if !matches!(title, Value::Undef) {
        c.seo.title = Some(title);
    }
    if !matches!(jsonld_v, Value::Undef) {
        let s = trim(&to_str(&jsonld_v)?).to_string();
        if !s.is_empty() {
            c.seo.jsonld = Some(s);
        }
    }
    Ok(())
}

/// line: a line chart of <point value> children
fn t_line(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw0 = c.raw_attrs(el);
    let a = c.a(el, scope, &raw0)?;
    if !eval_num(&attr_get(&a, "max"))?.is_normal_or_nonzero() {
        return c.fail("line", "needs max (the value at the top of the chart)", None, None);
    }
    let d = Rc::clone(&c.docs[el.0]);
    let pts = named_kids(&d, el, "point");
    if pts.len() < 2 {
        return c.fail("line", "needs at least two <point value> children", None, None);
    }
    let rest = other_kids(&d, el, "point");
    let unit = unit_of(&a)?;
    let mut vals = vec![];
    for &p in &pts {
        let raw = c.raw_attrs((el.0, p));
        let v = child_value(c, &raw, scope)?;
        if not_numeric(&v)? {
            return c.fail("point", &format!("\"{}\" needs a numeric value", text_of_el(c, (el.0, p))), None, None);
        }
        vals.push(eval_num(&v)?);
    }
    let label = if attr_get(&a, "label").truthy() {
        vstr(&attr_get(&a, "label"))?
    } else {
        let parts: Vec<String> = pts.iter().enumerate().map(|(i, &p)| format!("{}, {}{}", text_of_el(c, (el.0, p)), num_to_string(vals[i]), unit)).collect();
        format!("Line chart: {}.", parts.join(". "))
    };
    let n = pts.len();
    let max = eval_num(&attr_get(&a, "max"))?;
    let coords: Vec<String> = vals.iter().enumerate().map(|(i, v)| format!("{},{}", num_to_string((i as f64 / (n - 1) as f64) * 100.0), num_to_string(100.0 - (v / max) * 100.0))).collect();
    let pass = without(&a, &["max", "unit", "label", "length", "id"]);
    out.push_str("<section");
    attr_write(out, "", "id", &attr_get(&a, "id"))?;
    extra(out, &pass, "reel-line")?;
    out.push_str(" data-line data-pin");
    attr_write(out, "", "data-length", &pct_or(&attr_get(&a, "length"), "120")?)?;
    attr_write(out, "", "data-max", &attr_get(&a, "max"))?;
    out.push_str("><div class=\"line-inner\"><div class=\"line-chart\" role=\"img\"");
    attr_str_write(out, "", "aria-label", &label);
    out.push_str("><svg class=\"line-svg\" viewBox=\"0 0 100 100\" preserveAspectRatio=\"none\" aria-hidden=\"true\"><polyline class=\"line-path\" fill=\"none\" points=\"");
    out.push_str(&coords.join(" "));
    out.push_str("\" pathLength=\"1\" /></svg><div class=\"line-points\">");
    for (i, &p) in pts.iter().enumerate() {
        out.push_str("<div class=\"line-pt\"");
        attr_write(out, "", "data-value", &Value::Num(vals[i]))?;
        attr_str_write(out, "", "style", &format!("--i:{};--n:{}", i, n));
        out.push_str("><span class=\"line-val\"><b>0</b>");
        esc_into(out, &unit);
        out.push_str("</span><span class=\"line-label\">");
        children(c, (el.0, p), scope, out)?;
        out.push_str("</span></div>");
    }
    out.push_str("</div></div>");
    c.kids(el.0, &rest, scope, out)?;
    out.push_str("</div></section>");
    Ok(())
}

/// compare: two bars side by side, from two <side value> children
fn t_compare(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw0 = c.raw_attrs(el);
    let a = c.a(el, scope, &raw0)?;
    if !eval_num(&attr_get(&a, "max"))?.is_normal_or_nonzero() {
        return c.fail("compare", "needs max (the value of a full-height side)", None, None);
    }
    let d = Rc::clone(&c.docs[el.0]);
    let sides = named_kids(&d, el, "side");
    if sides.len() != 2 {
        return c.fail("compare", "needs exactly two <side value> children", None, None);
    }
    let rest = other_kids(&d, el, "side");
    let unit = unit_of(&a)?;
    let mut vals = vec![];
    for &s in &sides {
        let raw = c.raw_attrs((el.0, s));
        let v = child_value(c, &raw, scope)?;
        if not_numeric(&v)? {
            return c.fail("side", &format!("\"{}\" needs a numeric value", text_of_el(c, (el.0, s))), None, None);
        }
        vals.push(Value::Num(eval_num(&v)?));
    }
    let label = if attr_get(&a, "label").truthy() {
        vstr(&attr_get(&a, "label"))?
    } else {
        let mut parts = vec![];
        for (i, &s) in sides.iter().enumerate() {
            parts.push(format!("{}, {}{}", text_of_el(c, (el.0, s)), to_str(&vals[i])?, unit));
        }
        format!("Comparison: {}.", parts.join(". "))
    };
    let pass = without(&a, &["max", "unit", "label", "length", "id"]);
    out.push_str("<section");
    attr_write(out, "", "id", &attr_get(&a, "id"))?;
    extra(out, &pass, "compare")?;
    out.push_str(" data-compare data-pin");
    attr_write(out, "", "data-length", &pct_or(&attr_get(&a, "length"), "120")?)?;
    attr_write(out, "", "data-max", &attr_get(&a, "max"))?;
    out.push_str("><div class=\"compare-inner\"><div class=\"compare-sides\" role=\"img\"");
    attr_str_write(out, "", "aria-label", &label);
    out.push('>');
    for (i, &s) in sides.iter().enumerate() {
        out.push_str("<div class=\"compare-side\"");
        attr_write(out, "", "data-value", &vals[i])?;
        out.push_str("><span class=\"compare-val\"><b>0</b>");
        esc_into(out, &unit);
        out.push_str("</span><span class=\"compare-fill\"></span><span class=\"compare-label\">");
        children(c, (el.0, s), scope, out)?;
        out.push_str("</span></div>");
    }
    out.push_str("</div>");
    c.kids(el.0, &rest, scope, out)?;
    out.push_str("</div></section>");
    Ok(())
}

/// form: with whatsapp, a form that sends its fields to a WhatsApp chat; otherwise a plain form
fn t_form(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    if !defined(&a, "whatsapp") {
        return c.element(el.0, el.1, scope, out);
    }
    let digits = digits_of(&attr_get(&a, "whatsapp"))?;
    if digits.is_empty() {
        return c.fail("form", "needs whatsapp=\"60...\" with digits", Some(el), Some("add whatsapp=\"60123456789\""));
    }
    let pass = without(&a, &["whatsapp", "submit"]);
    out.push_str("<form");
    extra(out, &pass, "reel-form")?;
    attr_str_write(out, "", "data-whatsapp", &digits);
    out.push_str(" novalidate>");
    children(c, el, scope, out)?;
    let submit = if attr_get(&a, "submit").truthy() { vstr(&attr_get(&a, "submit"))? } else { "Send on WhatsApp".into() };
    out.push_str("<button type=\"submit\" class=\"reel-form-submit\">");
    esc_into(out, &submit);
    out.push_str("</button></form>");
    Ok(())
}

/// field: a labelled input, or a textarea with rows
fn t_field(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    if !attr_get(&a, "name").truthy() {
        return c.fail("field", "needs name", Some(el), Some("add name=\"message\""));
    }
    let name = vstr(&attr_get(&a, "name"))?;
    let id = if attr_get(&a, "id").truthy() {
        attr_get(&a, "id")
    } else {
        let safe: String = name.chars().flat_map(|ch| if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' { vec![ch] } else { vec!['-'; ch.len_utf16()] }).collect();
        v_str(&format!("reel-field-{}", safe))
    };
    let ty = if attr_get(&a, "type").truthy() { attr_get(&a, "type") } else { v_str("text") };
    let cls = [("class", attr_get(&a, "class"))];
    let label = match attr_get(&a, "label") {
        Value::Undef | Value::Null => attr_get(&a, "name"),
        l => l,
    };
    out.push_str("<div");
    extra(out, &cls, "reel-field")?;
    out.push_str("><label");
    attr_write(out, "", "for", &id)?;
    out.push('>');
    esc_into(out, &vstr(&label)?);
    out.push_str("</label>");
    if matches!(&ty, Value::Str(s) if &**s == "textarea") {
        let rows = if attr_get(&a, "rows").truthy() { attr_get(&a, "rows") } else { Value::Num(4.0) };
        out.push_str("<textarea");
        field_common(out, &id, &a)?;
        attr_write(out, "", "rows", &rows)?;
        out.push('>');
        children(c, el, scope, out)?;
        out.push_str("</textarea>");
    } else {
        out.push_str("<input");
        attr_write(out, "", "type", &ty)?;
        field_common(out, &id, &a)?;
        attr_write(out, "", "value", &attr_get(&a, "value"))?;
        out.push_str(" />");
    }
    out.push_str("</div>");
    Ok(())
}

/// The id, name, placeholder and required attributes of a field control
fn field_common(out: &mut String, id: &Value, a: &[(&str, Value)]) -> CR<()> {
    attr_write(out, "", "id", id)?;
    attr_write(out, "", "name", &attr_get(a, "name"))?;
    attr_write(out, "", "placeholder", &attr_get(a, "placeholder"))?;
    if defined(a, "required") {
        out.push_str(" required");
    }
    Ok(())
}

/// menu: a button that opens a navigation panel
fn t_menu(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    let pass = without(&a, &["label"]);
    let label = if attr_get(&a, "label").truthy() { attr_get(&a, "label") } else { v_str("Menu") };
    let id = if attr_get(&a, "id").truthy() { attr_get(&a, "id") } else { v_str("reel-menu") };
    out.push_str("<div");
    extra(out, &pass, "reel-menu")?;
    out.push_str(" data-menu><button type=\"button\" class=\"menu-btn\" aria-expanded=\"false\"");
    attr_write(out, "", "aria-controls", &id)?;
    attr_write(out, "", "aria-label", &label)?;
    out.push('>');
    let label_s = vstr(&label)?;
    esc_into(out, &label_s);
    out.push_str("</button><div");
    attr_write(out, "", "id", &id)?;
    out.push_str(" class=\"menu-panel\" hidden><nav aria-label=\"");
    esc_into(out, &label_s);
    out.push_str("\">");
    children(c, el, scope, out)?;
    out.push_str("</nav></div></div>");
    Ok(())
}

fn t_cursor(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    out.push_str("<div");
    extra(out, &a, "reel-cursor")?;
    out.push_str(" data-cursor aria-hidden=\"true\"></div>");
    Ok(())
}

fn t_magnetic(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    let pass = without(&a, &["strength"]);
    out.push_str("<div");
    extra(out, &pass, "reel-magnetic")?;
    out.push_str(" data-magnetic");
    attr_write(out, "", "data-strength", &attr_get(&a, "strength"))?;
    out.push('>');
    children(c, el, scope, out)?;
    out.push_str("</div>");
    Ok(())
}

fn t_hover(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    let pass = without(&a, &["scale"]);
    out.push_str("<div");
    extra(out, &pass, "reel-hover")?;
    out.push_str(" data-hover");
    attr_write(out, "", "data-scale", &attr_get(&a, "scale"))?;
    out.push('>');
    children(c, el, scope, out)?;
    out.push_str("</div>");
    Ok(())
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

// ---- 3D scenes: <scene>, the nodes (mesh, group, lamp, particles, ground, key) and import from modeler ----
// Mirrors the 3D part of compile.js. Values are checked for plain mistakes only; the runtime reads the same strings.

const VEC3: &[&str] = &["pos", "rot", "scale", "spin", "size", "area"];
const PATHS: &[&str] = &["target", "camera"];
const NUMS: &[&str] = &["detail", "seed", "glow", "count", "fov", "orbit", "exposure", "bloom", "power", "speed", "y"];
const UNITS: &[&str] = &["at", "float", "vary", "drift", "dof", "fog", "opacity", "rough", "metal"];

/// The allowed values of tag.attr, from editor/tags.json
fn value_list(tag: &str, attr: &str) -> Option<&'static [&'static str]> {
    crate::gen::VALUES.iter().find(|(k, _)| k.split_once('.') == Some((tag, attr))).map(|(_, v)| *v)
}

/// JS: String(s).trim() !== '' and Number(s) is finite
fn is_num(s: &str) -> bool {
    !trim(s).is_empty() && str_to_num(s).is_finite()
}

/// String(s).trim().split(/\s+/)
fn words(s: &str) -> Vec<&str> {
    split_ws(trim(s))
}

fn all_num(ws: &[&str]) -> bool {
    ws.iter().all(|w| is_num(w))
}

/// "x y z", or one number; `sizes` are the word counts allowed
fn is_vec(s: &str, sizes: &[usize]) -> bool {
    let w = words(s);
    sizes.contains(&w.len()) && all_num(&w)
}

/// "x y z, x y z, ...": every item has three numbers
fn is_path(s: &str) -> bool {
    s.split(',').all(|p| {
        let w = words(p);
        w.len() == 3 && all_num(&w)
    })
}

/// A css length (\d*\.?\d+ then vh, svh, dvh, vw, px, rem, em or %), or auto
fn css_height(s: &str) -> bool {
    if s == "auto" {
        return true;
    }
    let digits = |t: &str| !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit());
    ["vh", "svh", "dvh", "vw", "px", "rem", "em", "%"].iter().any(|u| match s.strip_suffix(u) {
        Some(n) => match n.find('.') {
            Some(i) => (n[..i].is_empty() || digits(&n[..i])) && digits(&n[i + 1..]),
            None => digits(n),
        },
        None => false,
    })
}

fn bad_value(c: &Compiler, tag: &str, el: El, k: &str, s: &str, msg: &str, fix: &str) -> CR<()> {
    c.fail(tag, &format!("{}=\"{}\" {}", k, s, msg), Some(el), Some(fix))
}

/// check3d(): plain mistakes in the attribute values of a 3D tag (names, scatter, vectors, paths, numbers, 0 to 1)
fn check3d(c: &mut Compiler, tag: &str, el: El, a: &[(&str, Value)]) -> CR<()> {
    for (k, v) in a {
        let s = to_str(v)?;
        if *k == "scatter" {
            scatter_check(c, el, &s)?;
            continue;
        }
        if let Some(list) = value_list(tag, k) {
            if !list.contains(&s.as_str()) {
                let fix = match suggest_match(&s, list, 2) {
                    Some(m) => format!("use {}=\"{}\"", k, m),
                    None => format!("use one of: {}", list.join(", ")),
                };
                return c.fail(tag, &format!("{}=\"{}\" is not a known {}", k, s, k), Some(el), Some(&fix));
            }
        }
        if *k == "height" {
            if !css_height(&s) {
                return bad_value(c, tag, el, k, &s, "is not a css height", "use height=\"100vh\" or height=\"80svh\"");
            }
        } else if VEC3.contains(k) {
            let sizes: &[usize] = if *k == "size" { &[1, 2, 3] } else { &[1, 3] };
            if !is_vec(&s, sizes) {
                let msg = if *k == "size" { "needs one, two or three numbers" } else { "needs one or three numbers" };
                return bad_value(c, tag, el, k, &s, msg, &format!("write {}=\"0 1 0\"", k));
            }
        } else if PATHS.contains(k) {
            if !is_path(&s) {
                return bad_value(c, tag, el, k, &s, "needs \"x y z\" or a path \"x y z, x y z\"", &format!("write {}=\"0 1 5\" or {}=\"0 1 5, 2 1 4\"", k, k));
            }
        } else if NUMS.contains(k) {
            if !is_num(&s) {
                return bad_value(c, tag, el, k, &s, "needs a number", &format!("write {}=\"2\"", k));
            }
        } else if UNITS.contains(k) && !(is_num(&s) && (0.0..=1.0).contains(&str_to_num(&s))) {
            return bad_value(c, tag, el, k, &s, "needs a number from 0 to 1", &format!("write {}=\"0.5\"", k));
        }
    }
    Ok(())
}

/// scatter="ring 5" or scatter="box 4 2 4": a known pattern, then a count (box: sizes)
fn scatter_check(c: &Compiler, el: El, s: &str) -> CR<()> {
    let w = words(s);
    let name = w[0];
    let rest = &w[1..];
    let patterns = value_list("mesh", "scatter").unwrap_or(&[]);
    if !patterns.contains(&name) {
        return c.fail("mesh", &format!("scatter=\"{}\": \"{}\" is not a pattern", s, name), Some(el), Some(&format!("use one of: {}", patterns.join(", "))));
    }
    let ok = if name == "box" {
        (rest.len() == 1 || rest.len() == 3) && all_num(rest)
    } else {
        rest.len() == 1 && {
            let n = str_to_num(rest[0]);
            n.is_finite() && n.fract() == 0.0 && n > 0.0
        }
    };
    if !ok {
        let need = if name == "box" { "sizes, like \"box 4 2 4\"".to_string() } else { format!("a count, like \"{} 6\"", name) };
        return c.fail("mesh", &format!("scatter=\"{}\" needs {}", s, need), Some(el), None);
    }
    Ok(())
}

/// The open tag of a 3D node: data-* attributes in the order written (a bare attribute stays bare)
fn node_open(out: &mut String, kind: &str, a: &[(&str, Value)]) -> CR<()> {
    out.push_str("<div data-node=\"");
    out.push_str(kind);
    out.push('"');
    for (k, v) in a {
        attr_write_bare(out, if k.starts_with("data-") { "" } else { "data-" }, k, v)?;
    }
    out.push_str(" hidden>");
    Ok(())
}

/// The children of a 3D node, with that node as the one a key sits in
fn kids_in(c: &mut Compiler, el: El, scope: &Scope, node: &'static str, out: &mut String) -> CR<()> {
    let outer = (c.node_kind.replace(node), std::mem::replace(&mut c.node_scoped, true));
    let r = children(c, el, scope, out);
    c.node_kind = outer.0;
    c.node_scoped = outer.1;
    r
}

/// inScene(): a 3D node must sit inside <scene>. Returns its attributes, checked.
fn in_scene<'r>(c: &mut Compiler, tag: &str, el: El, scope: &Scope, raw: &'r [(String, String)]) -> CR<Attrs<'r>> {
    if !c.in_scene {
        return c.fail(tag, "must be inside <scene>", Some(el), Some("wrap it: <scene alt=\"what the picture shows\">…</scene>"));
    }
    let a = c.a(el, scope, raw)?;
    check3d(c, tag, el, &a)?;
    Ok(a)
}

/// threeNode(): the open tag, the children, the close tag
fn three_node(c: &mut Compiler, kind: &'static str, el: El, scope: &Scope, a: &[(&str, Value)], out: &mut String) -> CR<()> {
    node_open(out, kind, a)?;
    kids_in(c, el, scope, kind, out)?;
    out.push_str("</div>");
    Ok(())
}

fn plain_node(c: &mut Compiler, kind: &'static str, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = in_scene(c, kind, el, scope, &raw)?;
    three_node(c, kind, el, scope, &a, out)
}

/// meshShape(): points and faces are passed on as they are, checked for plain mistakes. A custom shape's points and
/// faces are JSON; lathe, tube and extrude take "x y, x y, ...".
fn mesh_shape(c: &mut Compiler, el: El, a: &mut Attrs) -> CR<()> {
    for k in ["points", "faces"] {
        if let Some(slot) = a.iter_mut().find(|(n, _)| *n == k) {
            if !matches!(slot.1, Value::Undef | Value::Str(_)) {
                slot.1 = match json::stringify(&slot.1, "").map_err(|e| ex_diag(*e, None))? {
                    Some(text) => v_str(text.as_str()),
                    None => Value::Undef,
                };
            }
        }
    }
    let shape_s = match attr_get(a, "shape") {
        Value::Str(s) => s.to_string(),
        _ => String::new(),
    };
    let pointed = matches!(shape_s.as_str(), "lathe" | "tube" | "extrude");
    let custom = shape_s == "custom";
    if defined(a, "points") && !pointed && !custom {
        c.warn("mesh", "points only works with lathe, tube, extrude or custom", Some(el), None);
    }
    if defined(a, "faces") && !custom {
        c.warn("mesh", "faces only works with custom", Some(el), None);
    }
    if pointed {
        let pts = attr_get(a, "points");
        if matches!(pts, Value::Undef) {
            return c.fail("mesh", &format!("shape=\"{}\" needs points", shape_s), Some(el), Some("add points=\"0 0, 1 0.5, 0.6 2\""));
        }
        let text = to_str(&pts)?;
        let items: Vec<&str> = text.split(',').collect();
        if items.len() < 2 || !items.iter().all(|p| {
            let w = words(p);
            (w.len() == 2 || w.len() == 3) && all_num(&w)
        }) {
            return c.fail("mesh", "points must be \"x y, x y, ...\" (two or more)", Some(el), Some("write points=\"0 0, 1 0.5, 0.6 2\""));
        }
    }
    if !custom {
        return Ok(());
    }
    let pts = json_array(c, el, a, "points", "write points=\"[[0,0,0],[1,0,0],[0,1,0]]\"")?;
    let point3 = |p: &Value| match p {
        Value::Arr(xs) => {
            let xs = xs.borrow();
            xs.len() == 3 && xs.iter().all(|x| matches!(x, Value::Num(n) if n.is_finite()))
        }
        _ => false,
    };
    if !pts.iter().all(point3) {
        return c.fail("mesh", "points must be [[x, y, z], ...]", Some(el), Some("write points=\"[[0,0,0],[1,0,0],[0,1,0]]\""));
    }
    let n = pts.len();
    let fs = json_array(c, el, a, "faces", "write faces=\"[[0,1,2]]\"")?;
    let face_ok = |f: &Value| match f {
        Value::Arr(ix) => {
            let ix = ix.borrow();
            ix.len() >= 3 && ix.iter().all(|i| matches!(i, Value::Num(v) if v.is_finite() && v.fract() == 0.0 && *v >= 0.0 && *v < n as f64))
        }
        _ => false,
    };
    if !fs.iter().all(face_ok) {
        return c.fail("mesh", &format!("faces must list point numbers 0 to {}", n as i64 - 1), Some(el), Some("write faces=\"[[0,1,2]]\""));
    }
    Ok(())
}

/// JSON.parse of a custom shape's points or faces, as its items
fn json_array(c: &Compiler, el: El, a: &[(&str, Value)], k: &str, fix: &str) -> CR<Vec<Value>> {
    let v = attr_get(a, k);
    if matches!(v, Value::Undef) {
        return c.fail("mesh", &format!("shape=\"custom\" needs {}", k), Some(el), Some(fix));
    }
    let text = to_str(&v)?;
    match json::parse(&text) {
        Err(_) => c.fail("mesh", &format!("{} is not valid JSON", k), Some(el), Some(fix)),
        Ok(Value::Arr(items)) => Ok(items.borrow().clone()),
        Ok(_) => c.fail("mesh", &format!("{} must be a JSON array", k), Some(el), Some(fix)),
    }
}

/// encodeURIComponent: the UTF-8 bytes, with all but A-Z a-z 0-9 - _ . ! ~ * ' ( ) as %XX
fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for &b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

/// scene: a section whose first child is the canvas; the 3D nodes and the overlay children follow it
fn t_scene(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    if c.in_scene {
        return c.fail("scene", "cannot be inside another <scene>", Some(el), Some("use one <scene> per picture"));
    }
    let raw = c.raw_attrs(el);
    let a = c.a(el, scope, &raw)?;
    if !attr_get(&a, "alt").truthy() {
        return c.fail("scene", "needs alt=\"…\" describing the picture", Some(el), Some("add alt=\"a walnut desk lamp on grey stone\""));
    }
    check3d(c, "scene", el, &a)?;
    let pinned = defined(&a, "pin");
    let snap = snap_bits(c, el, scope, &a)?;
    let mut cls = String::from("scene");
    if pinned {
        cls.push_str(" pinned");
    }
    let class = attr_get(&a, "class");
    if class.truthy() {
        cls.push(' ');
        cls.push_str(&to_str(&class)?);
    }
    out.push_str("<section");
    attr_write(out, "", "id", &attr_get(&a, "id"))?;
    attr_str_write(out, "", "class", &cls);
    out.push_str(" data-scene");
    if pinned {
        out.push_str(" data-pin");
        attr_write(out, "", "data-length", &pct_or(&attr_get(&a, "length"), "150")?)?;
    }
    for (k, _) in raw.iter() {
        if matches!(k.as_str(), "id" | "class" | "pin" | "length" | "snap" | "alt") {
            continue;
        }
        attr_write_bare(out, if k.starts_with("data-") { "" } else { "data-" }, k, &attr_get(&a, k))?;
    }
    if defined(&a, "height") {
        attr_str_write(out, "", "style", &format!("height: {}", to_str(&attr_get(&a, "height"))?));
    }
    out.push_str(&snap);
    out.push('>');
    out.push_str("<canvas class=\"scene-cv\" role=\"img\"");
    attr_write(out, "", "aria-label", &attr_get(&a, "alt"))?;
    out.push_str("></canvas>");
    let outer_node = (c.node_kind.replace("scene"), std::mem::replace(&mut c.node_scoped, true));
    let outer_scene = std::mem::replace(&mut c.in_scene, true);
    let r = children(c, el, scope, out);
    c.in_scene = outer_scene;
    c.node_kind = outer_node.0;
    c.node_scoped = outer_node.1;
    r?;
    out.push_str("</section>");
    Ok(())
}

fn t_mesh(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let mut a = in_scene(c, "mesh", el, scope, &raw)?;
    mesh_shape(c, el, &mut a)?;
    three_node(c, "mesh", el, scope, &a, out)
}

fn t_group(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    plain_node(c, "group", el, scope, out)
}

fn t_lamp(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    plain_node(c, "lamp", el, scope, out)
}

fn t_particles(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    plain_node(c, "particles", el, scope, out)
}

fn t_ground(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    plain_node(c, "ground", el, scope, out)
}

/// key: where a node, a light or the camera is at a point in the scroll. It sits in a mesh, group, lamp, import or scene.
fn t_key(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    let a = in_scene(c, "key", el, scope, &raw)?;
    if !matches!(c.node_kind, Some("mesh" | "group" | "lamp" | "asset" | "scene")) {
        return c.fail("key", "must be inside a mesh, group, lamp, import or scene", Some(el), Some("put it in a node: <mesh><key at=\"0\">…</key></mesh>"));
    }
    if !defined(&a, "at") {
        return c.fail("key", "needs at=\"0..1\"", Some(el), Some("add at=\"0\" for the start and at=\"1\" for the end"));
    }
    node_open(out, "key", &a)?;
    out.push_str("</div>");
    Ok(())
}

/// import from modeler: a model in a project of the modeler. Inside a scene it is a node; elsewhere a <model>.
/// An <import src> is a component file and renders nothing here (define() loads it).
fn t_import(c: &mut Compiler, el: El, scope: &Scope, out: &mut String) -> CR<()> {
    let raw = c.raw_attrs(el);
    if raw_get(&raw, "from").is_none() {
        return Ok(());
    }
    let a = c.a(el, scope, &raw)?;
    let from = attr_get(&a, "from");
    if !matches!(&from, Value::Str(s) if &**s == "modeler") {
        return c.fail("import", &format!("from=\"{}\" is not a source", to_str(&from)?), Some(el), Some("use from=\"modeler\""));
    }
    let project = attr_get(&a, "project");
    if !project.truthy() {
        return c.fail("import", "needs project=\"…\", the project name in your modeler", Some(el), Some("write import from modeler (Chair Shop) (chair)"));
    }
    let object = attr_get(&a, "object");
    let object_part = if object.truthy() { encode_uri_component(&to_str(&object)?) } else { "_".to_string() };
    let url = format!("modeler/{}/{}", encode_uri_component(&to_str(&project)?), object_part);
    if !c.in_scene {
        let d = Rc::clone(&c.docs[el.0]);
        if d.kids(el.1).iter().any(|&k| d.is_elem(k)) {
            return c.fail("import", "only works with nodes and keys inside <scene>", Some(el), Some("move the import inside <scene>"));
        }
        return model_html(out, &[("src", v_str(&url))], &[]);
    }
    let rest = without(&a, &["from", "project", "object", "src"]);
    check3d(c, "import", el, &rest)?;
    let mut all: Attrs = vec![("src", v_str(&url))];
    all.extend(rest);
    three_node(c, "asset", el, scope, &all, out)
}
