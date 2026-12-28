//! The built-in functions and methods Reel expressions may use (the usual pure ones), with JS
//! semantics. Anything else is an error that names it.
use crate::eval::{call_callable, js, to_number, to_string, Ctx, Ex, R};
use crate::json;
use crate::value::*;
use std::cell::RefCell;
use std::rc::Rc;

/// Largest string or array a Reel expression may build (the page output limit is 8 MB).
pub const MAX_VALUE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum MathOp {
    Abs, Floor, Ceil, Round, Trunc, Sign, Sqrt, Cbrt, Pow, Min, Max, Log, Log2, Log10, Exp, Sin, Cos, Tan, Atan, Atan2, Hypot,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Native {
    MathNs,
    JsonNs,
    ObjectNs,
    ArrayNs,
    NumberFn,
    StringFn,
    BooleanFn,
    Math(MathOp),
    JsonStringify,
    ObjKeys,
    ObjValues,
    ObjEntries,
    ArrIsArray,
    ParseInt,
    ParseFloat,
    IsNaN,
    IsFinite,
}

impl Native {
    pub fn same(&self, o: &Native) -> bool {
        self == o
    }
    /// Math, JSON, Object and Array are objects in JS, not functions
    pub fn is_namespace(&self) -> bool {
        matches!(self, Native::MathNs | Native::JsonNs | Native::ObjectNs | Native::ArrayNs)
    }
}

pub fn native_source(n: &Native) -> String {
    format!("function {}() {{ [native code] }}", match n {
        Native::NumberFn => "Number",
        Native::StringFn => "String",
        Native::BooleanFn => "Boolean",
        _ => "",
    })
}

fn math_op(name: &str) -> Option<MathOp> {
    use MathOp::*;
    Some(match name {
        "abs" => Abs, "floor" => Floor, "ceil" => Ceil, "round" => Round, "trunc" => Trunc, "sign" => Sign,
        "sqrt" => Sqrt, "cbrt" => Cbrt, "pow" => Pow, "min" => Min, "max" => Max, "log" => Log, "log2" => Log2,
        "log10" => Log10, "exp" => Exp, "sin" => Sin, "cos" => Cos, "tan" => Tan, "atan" => Atan, "atan2" => Atan2,
        "hypot" => Hypot,
        _ => return None,
    })
}

pub fn global(name: &str) -> Option<Value> {
    Some(match name {
        "undefined" => Value::Undef,
        "NaN" => Value::Num(f64::NAN),
        "Infinity" => Value::Num(f64::INFINITY),
        "Math" => Value::Native(Native::MathNs),
        "JSON" => Value::Native(Native::JsonNs),
        "Object" => Value::Native(Native::ObjectNs),
        "Array" => Value::Native(Native::ArrayNs),
        "Number" => Value::Native(Native::NumberFn),
        "String" => Value::Native(Native::StringFn),
        "Boolean" => Value::Native(Native::BooleanFn),
        "parseInt" => Value::Native(Native::ParseInt),
        "parseFloat" => Value::Native(Native::ParseFloat),
        "isNaN" => Value::Native(Native::IsNaN),
        "isFinite" => Value::Native(Native::IsFinite),
        _ => return None,
    })
}

fn arr_val(v: Vec<Value>) -> Value {
    Value::Arr(Rc::new(RefCell::new(v)))
}

fn strv(s: String) -> Value {
    Value::Str(JsStr::from(s))
}

fn check_len(n: usize) -> R<()> {
    if n > MAX_VALUE_BYTES {
        return Err(Box::new(Ex::Limit(format!("a value grew past the {} MB output limit", MAX_VALUE_BYTES / 1024 / 1024))));
    }
    Ok(())
}

/// Property read: own properties only (plus length and indexes).
pub fn get_prop(v: &Value, name: &str) -> R<Value> {
    match v {
        Value::Undef | Value::Null => js(format!("Cannot read properties of {} (reading '{}')", if matches!(v, Value::Null) { "null" } else { "undefined" }, name)),
        Value::Str(s) => Ok(if name == "length" { Value::Num(s.len16() as f64) } else { index_or_undef_str(s, name) }),
        Value::Arr(a) => {
            if name == "length" {
                return Ok(Value::Num(a.borrow().len() as f64));
            }
            match name.parse::<usize>() {
                Ok(i) if i.to_string() == name => Ok(a.borrow().get(i).cloned().unwrap_or(Value::Undef)),
                _ => Ok(Value::Undef),
            }
        }
        Value::Obj(o) => Ok(o.borrow().get(name).cloned().unwrap_or(Value::Undef)),
        Value::Native(n) => Ok(match (n, name) {
            (Native::MathNs, "PI") => Value::Num(std::f64::consts::PI),
            (Native::MathNs, "E") => Value::Num(std::f64::consts::E),
            (Native::MathNs, "LN2") => Value::Num(std::f64::consts::LN_2),
            (Native::MathNs, "LN10") => Value::Num(std::f64::consts::LN_10),
            (Native::MathNs, "SQRT2") => Value::Num(std::f64::consts::SQRT_2),
            (Native::MathNs, "SQRT1_2") => Value::Num(std::f64::consts::FRAC_1_SQRT_2),
            (Native::MathNs, _) => math_op(name).map(|op| Value::Native(Native::Math(op))).unwrap_or(Value::Undef),
            (Native::JsonNs, "stringify") => Value::Native(Native::JsonStringify),
            (Native::ObjectNs, "keys") => Value::Native(Native::ObjKeys),
            (Native::ObjectNs, "values") => Value::Native(Native::ObjValues),
            (Native::ObjectNs, "entries") => Value::Native(Native::ObjEntries),
            (Native::ArrayNs, "isArray") => Value::Native(Native::ArrIsArray),
            _ => Value::Undef,
        }),
        _ => Ok(Value::Undef),
    }
}

fn index_or_undef_str(s: &JsStr, name: &str) -> Value {
    match name.parse::<usize>() {
        Ok(i) if i.to_string() == name => {
            if s.is_ascii() {
                return s.as_bytes().get(i).map(|b| strv((*b as char).to_string())).unwrap_or(Value::Undef);
            }
            s.units().get(i).map(|u| strv(from_utf16(&[*u]))).unwrap_or(Value::Undef)
        }
        _ => Value::Undef,
    }
}

/// obj[key]
pub fn get_index(v: &Value, k: &Value) -> R<Value> {
    if let (Value::Arr(a), Value::Num(n)) = (v, k) {
        if *n >= 0.0 && n.fract() == 0.0 {
            return Ok(a.borrow().get(*n as usize).cloned().unwrap_or(Value::Undef));
        }
    }
    let key = match k {
        Value::Str(s) => s.to_string(),
        other => to_string(other)?,
    };
    get_prop(v, &key)
}

fn int_arg(v: Option<&Value>) -> R<f64> {
    let n = match v {
        None | Some(Value::Undef) => 0.0,
        Some(x) => to_number(x)?,
    };
    Ok(if n.is_nan() { 0.0 } else { n.trunc() })
}

fn rel(n: f64, len: usize) -> usize {
    let len = len as f64;
    if n < 0.0 { (len + n).max(0.0) as usize } else { n.min(len) as usize }
}

fn arg(args: &[Value], i: usize) -> Value {
    args.get(i).cloned().unwrap_or(Value::Undef)
}

fn unsupported<T>(what: &str, name: &str) -> R<T> {
    js(format!("{}() is not supported on {} in Reel expressions", name, what))
}

/// obj.method(args): the supported methods of each value type.
pub fn call_method(recv: &Value, name: &str, args: Vec<Value>, cx: &mut Ctx) -> R<Value> {
    match recv {
        Value::Arr(a) => array_method(a, name, args, cx),
        Value::Str(s) => string_method(s, name, args, cx),
        Value::Num(n) => match name {
            "toFixed" => {
                let d = int_arg(args.first())?;
                if !(0.0..=100.0).contains(&d) {
                    return js("toFixed() digits argument must be between 0 and 100");
                }
                Ok(strv(to_fixed(*n, d as usize)))
            }
            "toString" if matches!(args.first(), None | Some(Value::Undef)) => Ok(strv(num_to_string(*n))),
            _ => unsupported("a number", name),
        },
        Value::Bool(b) if name == "toString" => Ok(strv(b.to_string())),
        Value::Obj(_) if name == "toString" => Ok(strv(to_string(recv)?)),
        Value::Native(n) => native_method(*n, name, args, cx),
        _ => unsupported("this value", name),
    }
}

fn native_method(n: Native, name: &str, args: Vec<Value>, cx: &mut Ctx) -> R<Value> {
    match get_prop(&Value::Native(n), name)? {
        Value::Native(f) => call_native(&f, args, cx),
        _ => unsupported("this namespace", name),
    }
}

pub fn call_native(n: &Native, args: Vec<Value>, _cx: &mut Ctx) -> R<Value> {
    let a0 = arg(&args, 0);
    Ok(match n {
        Native::MathNs | Native::JsonNs | Native::ObjectNs | Native::ArrayNs => return js("this namespace is not callable in Reel expressions"),
        Native::NumberFn => Value::Num(if args.is_empty() { 0.0 } else { to_number(&a0)? }),
        Native::StringFn => strv(if args.is_empty() { String::new() } else { to_string(&a0)? }),
        Native::BooleanFn => Value::Bool(a0.truthy()),
        Native::ParseInt => Value::Num(parse_int(&to_string(&a0)?, &arg(&args, 1))?),
        Native::ParseFloat => Value::Num(parse_float(&to_string(&a0)?)),
        Native::IsNaN => Value::Bool(to_number(&a0)?.is_nan()),
        Native::IsFinite => Value::Bool(to_number(&a0)?.is_finite()),
        Native::ArrIsArray => Value::Bool(matches!(a0, Value::Arr(_))),
        Native::JsonStringify => {
            if !matches!(arg(&args, 1), Value::Undef | Value::Null) {
                return js("JSON.stringify with a replacer is not supported in Reel expressions");
            }
            let indent = match arg(&args, 2) {
                Value::Num(x) => " ".repeat((x.clamp(0.0, 10.0)) as usize),
                Value::Str(s) => s.chars().take(10).collect(),
                _ => String::new(),
            };
            match json::stringify(&a0, &indent)? {
                Some(s) => strv(s),
                None => Value::Undef,
            }
        }
        Native::ObjKeys | Native::ObjValues | Native::ObjEntries => {
            let pairs = own_entries(&a0)?;
            let items: Vec<Value> = pairs
                .into_iter()
                .map(|(k, v)| match n {
                    Native::ObjKeys => strv(k),
                    Native::ObjValues => v,
                    _ => arr_val(vec![strv(k), v]),
                })
                .collect();
            arr_val(items)
        }
        Native::Math(op) => math(*op, &args)?,
    })
}

fn own_entries(v: &Value) -> R<Vec<(String, Value)>> {
    Ok(match v {
        Value::Obj(o) => {
            let o = o.borrow();
            o.ordered_keys().into_iter().map(|i| (o.keys[i].to_string(), o.vals[i].clone())).collect()
        }
        Value::Arr(a) => a.borrow().iter().enumerate().map(|(i, x)| (i.to_string(), x.clone())).collect(),
        Value::Str(s) => s.encode_utf16().enumerate().map(|(i, u)| (i.to_string(), strv(from_utf16(&[u])))).collect(),
        Value::Undef | Value::Null => return js("Cannot convert undefined or null to object"),
        _ => vec![],
    })
}

pub fn pow(b: f64, e: f64) -> f64 {
    if e.is_nan() || ((b == 1.0 || b == -1.0) && e.is_infinite()) {
        return f64::NAN;
    }
    b.powf(e)
}

fn math(op: MathOp, args: &[Value]) -> R<Value> {
    let nums: Vec<f64> = args.iter().map(to_number).collect::<R<Vec<f64>>>()?;
    let x = nums.first().copied().unwrap_or(f64::NAN);
    let y = nums.get(1).copied().unwrap_or(f64::NAN);
    use MathOp::*;
    let r = match op {
        Abs => x.abs(),
        Floor => x.floor(),
        Ceil => x.ceil(),
        Trunc => x.trunc(),
        Round => {
            if !x.is_finite() || x.fract() == 0.0 {
                x
            } else {
                let f = x.floor();
                let r = if x - f >= 0.5 { f + 1.0 } else { f };
                if r == 0.0 && x < 0.0 { -0.0 } else { r }
            }
        }
        Sign => if x.is_nan() || x == 0.0 { x } else { x.signum() },
        Sqrt => x.sqrt(),
        Cbrt => x.cbrt(),
        Pow => pow(x, y),
        Min | Max => {
            let mut best = if op == Min { f64::INFINITY } else { f64::NEG_INFINITY };
            for &v in &nums {
                if v.is_nan() {
                    best = f64::NAN;
                    break;
                }
                let better = if op == Min { v < best || (v == 0.0 && best == 0.0 && v.is_sign_negative()) } else { v > best || (v == 0.0 && best == 0.0 && !v.is_sign_negative()) };
                if better {
                    best = v;
                }
            }
            best
        }
        Log => x.ln(),
        Log2 => x.log2(),
        Log10 => x.log10(),
        Exp => x.exp(),
        Sin => x.sin(),
        Cos => x.cos(),
        Tan => x.tan(),
        Atan => x.atan(),
        Atan2 => x.atan2(y),
        Hypot => hypot(&nums),
    };
    Ok(Value::Num(r))
}

/// Math.hypot as V8 computes it: scaled by the largest magnitude, with Kahan summation.
fn hypot(nums: &[f64]) -> f64 {
    let max = nums.iter().filter(|v| !v.is_nan()).fold(0f64, |m, v| m.max(v.abs()));
    if max == f64::INFINITY {
        return f64::INFINITY;
    }
    if nums.iter().any(|v| v.is_nan()) {
        return f64::NAN;
    }
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut comp) = (0f64, 0f64);
    for v in nums {
        let n = v.abs() / max;
        let summand = n * n - comp;
        let prelim = sum + summand;
        comp = (prelim - sum) - summand;
        sum = prelim;
    }
    sum.sqrt() * max
}

pub fn parse_int(s: &str, radix: &Value) -> R<f64> {
    let mut t = trim_start(s);
    let mut neg = false;
    if let Some(r) = t.strip_prefix('-') {
        neg = true;
        t = r;
    } else if let Some(r) = t.strip_prefix('+') {
        t = r;
    }
    let mut r = match radix {
        Value::Undef => 0,
        v => crate::value::to_int32(to_number(v)?),
    };
    let mut strip = true;
    if r != 0 {
        if !(2..=36).contains(&r) {
            return Ok(f64::NAN);
        }
        if r != 16 {
            strip = false;
        }
    } else {
        r = 10;
    }
    if strip && (t.starts_with("0x") || t.starts_with("0X")) {
        t = &t[2..];
        r = 16;
    }
    let digits: String = t.chars().take_while(|c| c.is_digit(r as u32)).collect();
    if digits.is_empty() {
        return Ok(f64::NAN);
    }
    let v = if r == 10 {
        digits.parse::<f64>().unwrap_or(f64::NAN)
    } else {
        digits.chars().fold(0f64, |a, c| a * r as f64 + c.to_digit(r as u32).unwrap() as f64)
    };
    Ok(if neg { -v } else { v })
}

pub fn parse_float(s: &str) -> f64 {
    let t = trim_start(s);
    let b = t.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    if t[i..].starts_with("Infinity") {
        return if b.first() == Some(&b'-') { f64::NEG_INFINITY } else { f64::INFINITY };
    }
    let st = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let mut digits = i - st;
    if i < b.len() && b[i] == b'.' {
        let save = i;
        i += 1;
        let f0 = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        digits += i - f0;
        if i == f0 && digits == 0 {
            i = save;
        }
    }
    if digits == 0 {
        return f64::NAN;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        let save = i;
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let e0 = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == e0 {
            i = save;
        }
    }
    let text = t[..i].trim_end_matches('.');
    text.parse::<f64>().unwrap_or(f64::NAN)
}

fn array_method(a: &ArrRef, name: &str, args: Vec<Value>, cx: &mut Ctx) -> R<Value> {
    let arr_v = Value::Arr(a.clone());
    let f = arg(&args, 0);
    let cb_check = || -> R<()> {
        if matches!(f, Value::Func(_) | Value::Native(_)) { Ok(()) } else { js(format!("{} is not a function", to_string(&f).unwrap_or_default())) }
    };
    let snapshot = || a.borrow().clone();
    Ok(match name {
        "length" => Value::Num(a.borrow().len() as f64),
        "map" | "filter" | "find" | "findIndex" | "some" | "every" => {
            cb_check()?;
            let items = snapshot();
            let mut out = vec![];
            for (i, it) in items.iter().enumerate() {
                cx.tick()?;
                let r = call_callable(&f, vec![it.clone(), Value::Num(i as f64), arr_v.clone()], cx)?;
                match name {
                    "map" => out.push(r),
                    "filter" => if r.truthy() { out.push(it.clone()) },
                    "find" => if r.truthy() { return Ok(it.clone()) },
                    "findIndex" => if r.truthy() { return Ok(Value::Num(i as f64)) },
                    "some" => if r.truthy() { return Ok(Value::Bool(true)) },
                    _ => if !r.truthy() { return Ok(Value::Bool(false)) },
                }
            }
            match name {
                "map" | "filter" => {
                    check_len(out.len() * 16)?;
                    arr_val(out)
                }
                "find" => Value::Undef,
                "findIndex" => Value::Num(-1.0),
                "some" => Value::Bool(false),
                _ => Value::Bool(true),
            }
        }
        "reduce" => {
            cb_check()?;
            let items = snapshot();
            let mut it = items.iter().enumerate();
            let mut acc = if args.len() >= 2 {
                args[1].clone()
            } else {
                match it.next() {
                    Some((_, v)) => v.clone(),
                    None => return js("Reduce of empty array with no initial value"),
                }
            };
            for (i, v) in it {
                cx.tick()?;
                acc = call_callable(&f, vec![acc, v.clone(), Value::Num(i as f64), arr_v.clone()], cx)?;
            }
            acc
        }
        "slice" => {
            let len = a.borrow().len();
            let s = rel(int_arg(args.first())?, len);
            let e = match args.get(1) {
                None | Some(Value::Undef) => len,
                Some(v) => rel(to_number(v)?.trunc().max(f64::MIN), len),
            };
            let items = a.borrow();
            arr_val(if s < e { items[s..e].to_vec() } else { vec![] })
        }
        "join" => {
            let sep = match args.first() {
                None | Some(Value::Undef) => ",".to_string(),
                Some(v) => to_string(v)?,
            };
            // no callbacks run while joining, so the array can be read in place
            let items = a.borrow();
            let mut out = String::new();
            for (i, it) in items.iter().enumerate() {
                if i > 0 {
                    out.push_str(&sep);
                }
                if !it.is_nullish() {
                    out.push_str(&to_string(it)?);
                }
                check_len(out.len())?;
            }
            strv(out)
        }
        "includes" | "indexOf" => {
            let len = a.borrow().len();
            let from = rel(int_arg(args.get(1))?, len);
            let items = a.borrow();
            let found = items.iter().enumerate().skip(from).position(|(_, v)| {
                if name == "includes" {
                    strict_eq(v, &f) || matches!((v, &f), (Value::Num(x), Value::Num(y)) if x.is_nan() && y.is_nan())
                } else {
                    strict_eq(v, &f)
                }
            });
            match (name, found) {
                ("includes", found) => Value::Bool(found.is_some()),
                (_, Some(i)) => Value::Num((i + from) as f64),
                _ => Value::Num(-1.0),
            }
        }
        "at" => {
            let n = int_arg(args.first())?;
            let items = a.borrow();
            let i = if n < 0.0 { items.len() as f64 + n } else { n };
            if i < 0.0 || i >= items.len() as f64 { Value::Undef } else { items[i as usize].clone() }
        }
        "concat" => {
            let mut out = snapshot();
            for v in &args {
                match v {
                    Value::Arr(b) => out.extend(b.borrow().iter().cloned()),
                    other => out.push(other.clone()),
                }
            }
            check_len(out.len() * 16)?;
            arr_val(out)
        }
        "reverse" => {
            a.borrow_mut().reverse();
            arr_v
        }
        "sort" => {
            let items = snapshot();
            let (mut vals, undefs): (Vec<Value>, Vec<Value>) = items.into_iter().partition(|v| !matches!(v, Value::Undef));
            let sorted = if matches!(f, Value::Undef) {
                let keyed: Vec<(String, Value)> = vals.iter().map(|v| Ok((to_string(v)?, v.clone()))).collect::<R<_>>()?;
                let mut keyed = keyed;
                keyed.sort_by(|x, y| str_cmp(&x.0, &y.0));
                keyed.into_iter().map(|(_, v)| v).collect()
            } else {
                cb_check()?;
                merge_sort(&mut vals, &mut |x, y| {
                    let r = to_number(&call_callable(&f, vec![x.clone(), y.clone()], cx)?)?;
                    Ok(r.is_nan() || r <= 0.0)
                })?;
                vals
            };
            let mut all = sorted;
            all.extend(undefs);
            *a.borrow_mut() = all;
            arr_v
        }
        _ => return unsupported("an array", name),
    })
}

/// Stable merge sort; `le(x, y)` is true when x may stay before y.
fn merge_sort(v: &mut Vec<Value>, le: &mut dyn FnMut(&Value, &Value) -> R<bool>) -> R<()> {
    if v.len() <= 1 {
        return Ok(());
    }
    let right: Vec<Value> = v.split_off(v.len() / 2);
    let mut left = std::mem::take(v);
    let mut right = right;
    merge_sort(&mut left, le)?;
    merge_sort(&mut right, le)?;
    let (mut i, mut j) = (0, 0);
    while i < left.len() && j < right.len() {
        if le(&left[i], &right[j])? {
            v.push(left[i].clone());
            i += 1;
        } else {
            v.push(right[j].clone());
            j += 1;
        }
    }
    v.extend_from_slice(&left[i..]);
    v.extend_from_slice(&right[j..]);
    Ok(())
}

fn find_units(hay: &[u16], needle: &[u16], from: usize) -> Option<usize> {
    if needle.is_empty() {
        return if from <= hay.len() { Some(from) } else { None };
    }
    if hay.len() < needle.len() {
        return None;
    }
    (from..=hay.len() - needle.len()).find(|&i| hay[i..i + needle.len()] == *needle)
}

fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn string_method(s: &JsStr, name: &str, args: Vec<Value>, cx: &mut Ctx) -> R<Value> {
    // these need no code units
    match name {
        "toUpperCase" => return Ok(strv(s.to_uppercase())),
        "toLowerCase" => return Ok(strv(s.to_lowercase())),
        "trim" => return Ok(strv(trim(s).to_string())),
        "trimStart" => return Ok(strv(trim_start(s).to_string())),
        "trimEnd" => return Ok(strv(trim_end(s).to_string())),
        "concat" => {
            let mut out = s.to_string();
            for v in &args {
                out.push_str(&to_string(v)?);
            }
            check_len(out.len())?;
            return Ok(strv(out));
        }
        "repeat" => {
            let n = int_arg(args.first())?;
            if n < 0.0 || n.is_infinite() {
                return js(format!("Invalid count value: {}", num_to_string(n)));
            }
            if (s.len() as f64) * n > MAX_VALUE_BYTES as f64 {
                return Err(Box::new(Ex::Limit("repeat() result is past the output limit".into())));
            }
            return Ok(strv(s.repeat(n as usize)));
        }
        _ => {}
    }
    // ASCII text: a code unit is a byte, so these need no copy of the text
    if s.is_ascii() {
        match name {
            "length" => return Ok(Value::Num(s.len() as f64)),
            "charAt" => {
                let i = int_arg(args.first())?;
                return Ok(if i < 0.0 || i >= s.len() as f64 { strv(String::new()) } else { strv((s.as_bytes()[i as usize] as char).to_string()) });
            }
            "charCodeAt" => {
                let i = int_arg(args.first())?;
                return Ok(if i < 0.0 || i >= s.len() as f64 { Value::Num(f64::NAN) } else { Value::Num(s.as_bytes()[i as usize] as f64) });
            }
            "at" => {
                let n = int_arg(args.first())?;
                let i = if n < 0.0 { s.len() as f64 + n } else { n };
                return Ok(if i < 0.0 || i >= s.len() as f64 { Value::Undef } else { strv((s.as_bytes()[i as usize] as char).to_string()) });
            }
            _ => {}
        }
    }
    let u = s.units();
    let len = u.len();
    let a0 = arg(&args, 0);
    let a1 = arg(&args, 1);
    Ok(match name {
        "length" => Value::Num(len as f64),
        "charAt" => {
            let i = int_arg(args.first())?;
            if i < 0.0 || i >= len as f64 { strv(String::new()) } else { strv(from_utf16(&[u[i as usize]])) }
        }
        "charCodeAt" => {
            let i = int_arg(args.first())?;
            if i < 0.0 || i >= len as f64 { Value::Num(f64::NAN) } else { Value::Num(u[i as usize] as f64) }
        }
        "at" => {
            let n = int_arg(args.first())?;
            let i = if n < 0.0 { len as f64 + n } else { n };
            if i < 0.0 || i >= len as f64 { Value::Undef } else { strv(from_utf16(&[u[i as usize]])) }
        }
        "indexOf" | "includes" | "startsWith" | "endsWith" | "lastIndexOf" => {
            let needle = units(&to_string(&a0)?);
            match name {
                "indexOf" => {
                    let from = rel(int_arg(args.get(1))?, len);
                    Value::Num(find_units(&u, &needle, from).map(|i| i as f64).unwrap_or(-1.0))
                }
                "includes" => {
                    let from = rel(int_arg(args.get(1))?, len);
                    Value::Bool(find_units(&u, &needle, from).is_some())
                }
                "startsWith" => {
                    let from = rel(int_arg(args.get(1))?, len);
                    Value::Bool(u[from..].starts_with(&needle))
                }
                "endsWith" => {
                    let end = match args.get(1) {
                        None | Some(Value::Undef) => len,
                        Some(v) => rel(to_number(v)?.trunc(), len),
                    };
                    Value::Bool(u[..end].ends_with(&needle))
                }
                _ => {
                    let last = (0..=len.saturating_sub(needle.len())).rev().find(|&i| needle.len() <= len && u[i..i + needle.len()] == needle[..]);
                    Value::Num(last.map(|i| i as f64).unwrap_or(-1.0))
                }
            }
        }
        "slice" => {
            let st = rel(int_arg(args.first())?, len);
            let en = match args.get(1) {
                None | Some(Value::Undef) => len,
                Some(v) => rel(to_number(v)?.trunc().max(f64::MIN), len),
            };
            strv(if st < en { from_utf16(&u[st..en]) } else { String::new() })
        }
        "substring" | "substr" => {
            if name == "substr" {
                let st = rel(int_arg(args.first())?, len);
                let n = match args.get(1) {
                    None | Some(Value::Undef) => len - st,
                    Some(v) => to_number(v)?.trunc().max(0.0).min((len - st) as f64) as usize,
                };
                strv(from_utf16(&u[st..st + n]))
            } else {
                let clamp = |n: f64| if n.is_nan() { 0 } else { n.max(0.0).min(len as f64) as usize };
                let a = clamp(int_arg(args.first())?);
                let b = match args.get(1) {
                    None | Some(Value::Undef) => len,
                    Some(v) => clamp(to_number(v)?.trunc()),
                };
                let (st, en) = if a < b { (a, b) } else { (b, a) };
                strv(from_utf16(&u[st..en]))
            }
        }
        "padStart" | "padEnd" => {
            let target = int_arg(args.first())?.max(0.0);
            if target > MAX_VALUE_BYTES as f64 {
                return Err(Box::new(Ex::Limit("padStart/padEnd target is past the output limit".into())));
            }
            let target = target as usize;
            let fill = match args.get(1) {
                None | Some(Value::Undef) => units(" "),
                Some(v) => units(&to_string(v)?),
            };
            if target <= len || fill.is_empty() {
                strv(s.to_string())
            } else {
                let need = target - len;
                let pad: Vec<u16> = fill.iter().cycle().take(need).copied().collect();
                let out: Vec<u16> = if name == "padStart" { [pad, u.to_vec()].concat() } else { [u.to_vec(), pad].concat() };
                strv(from_utf16(&out))
            }
        }
        "split" => {
            let items: Vec<Value> = match args.first() {
                None | Some(Value::Undef) => vec![strv(s.to_string())],
                Some(sep) => {
                    let sep = units(&to_string(sep)?);
                    let limit = match args.get(1) {
                        None | Some(Value::Undef) => u32::MAX as usize,
                        Some(v) => crate::value::to_int32(to_number(v)?) as u32 as usize,
                    };
                    let mut parts: Vec<Value> = vec![];
                    if u.is_empty() {
                        if !sep.is_empty() {
                            parts.push(strv(String::new()));
                        }
                    } else if sep.is_empty() {
                        parts = u.iter().map(|c| strv(from_utf16(&[*c]))).collect();
                    } else {
                        let mut start = 0;
                        while let Some(i) = find_units(&u, &sep, start) {
                            parts.push(strv(from_utf16(&u[start..i])));
                            start = i + sep.len();
                        }
                        parts.push(strv(from_utf16(&u[start..])));
                    }
                    parts.truncate(limit);
                    parts
                }
            };
            arr_val(items)
        }
        "replace" | "replaceAll" => {
            let search = units(&to_string(&a0)?);
            let repl = a1.clone();
            let mut positions = vec![];
            let mut from = 0;
            while let Some(i) = find_units(&u, &search, from) {
                positions.push(i);
                if name == "replace" {
                    break;
                }
                from = i + search.len().max(1);
                if from > len {
                    break;
                }
            }
            let mut out: Vec<u16> = vec![];
            let mut last = 0;
            for &p in &positions {
                out.extend_from_slice(&u[last..p]);
                let matched = &u[p..p + search.len()];
                let rep: Vec<u16> = match &repl {
                    Value::Func(_) | Value::Native(_) => {
                        units(&to_string(&call_callable(&repl, vec![strv(from_utf16(matched)), Value::Num(p as f64), Value::Str(s.clone())], cx)?)?)
                    }
                    other => expand_repl(&to_string(other)?, &u, p, matched),
                };
                out.extend(rep);
                check_len(out.len() * 2)?;
                last = p + search.len();
            }
            out.extend_from_slice(&u[last.min(len)..]);
            strv(from_utf16(&out))
        }
        _ => return unsupported("a string", name),
    })
}

/// $$, $&, $`, $' in a replacement string
fn expand_repl(r: &str, u: &[u16], p: usize, matched: &[u16]) -> Vec<u16> {
    let ru = units(r);
    let mut out = vec![];
    let mut i = 0;
    while i < ru.len() {
        if ru[i] == b'$' as u16 && i + 1 < ru.len() {
            match ru[i + 1] as u8 {
                b'$' if ru[i + 1] < 128 => {
                    out.push(b'$' as u16);
                    i += 2;
                    continue;
                }
                b'&' if ru[i + 1] < 128 => {
                    out.extend_from_slice(matched);
                    i += 2;
                    continue;
                }
                b'`' if ru[i + 1] < 128 => {
                    out.extend_from_slice(&u[..p]);
                    i += 2;
                    continue;
                }
                b'\'' if ru[i + 1] < 128 => {
                    out.extend_from_slice(&u[(p + matched.len()).min(u.len())..]);
                    i += 2;
                    continue;
                }
                _ => {}
            }
        }
        out.push(ru[i]);
        i += 1;
    }
    out
}

