//! Evaluates the expression AST with JS semantics over the values in value.rs. Own-property lookups
//! only; a step counter bounds every run (the caller maps Limit to a compile error).
use crate::builtins;
use crate::expr::{Bin, Expr, Log, Un};
use crate::value::*;
use std::rc::Rc;

pub type Scope = Vec<(Rc<str>, Value)>;

/// The names an expression sees: the parameters of the running arrow function (`local`) over the
/// scope it was created in (`base`). Nothing is copied when a call runs.
#[derive(Clone, Copy)]
struct Env<'a> {
    /// the parameters of the running arrow function and their arguments
    names: &'a [Rc<str>],
    values: &'a [Value],
    base: &'a Scope,
}

pub struct Closure {
    pub params: Vec<Rc<str>>,
    pub body: Rc<Expr>,
    /// the scope the arrow was created in (shared by every call of it)
    pub scope: Rc<Scope>,
    pub src: Rc<str>,
}

/// Js: an error a JS expression would throw (message as V8 words it). Limit: a resource limit.
#[derive(Debug)]
pub enum Ex {
    Js(String),
    Limit(String),
}

/// Boxed so that a result is two words (a Value with a niche), returned in registers.
pub type R<T> = Result<T, Box<Ex>>;

pub fn js<T>(msg: impl Into<String>) -> R<T> {
    Err(Box::new(Ex::Js(msg.into())))
}

pub struct Ctx {
    pub steps: u64,
    pub max_steps: u64,
}

impl Ctx {
    #[inline(always)]
    pub fn tick(&mut self) -> R<()> {
        self.steps += 1;
        if self.steps > self.max_steps {
            return Err(self.limit());
        }
        Ok(())
    }
    #[cold]
    #[inline(never)]
    fn limit(&self) -> Box<Ex> {
        Box::new(Ex::Limit(format!("expression steps exceed the limit of {}", self.max_steps)))
    }
}

thread_local! {
    static NAMES: std::cell::RefCell<std::collections::HashSet<Rc<str>>> = std::cell::RefCell::new(Default::default());
}

/// The shared copy of a scope or identifier name. Names made here are compared by address.
pub fn intern(s: &str) -> Rc<str> {
    NAMES.with(|n| {
        let mut n = n.borrow_mut();
        if let Some(r) = n.get(s) {
            return r.clone();
        }
        let r: Rc<str> = Rc::from(s);
        n.insert(r.clone());
        r
    })
}

fn find<'a>(entries: &'a [(Rc<str>, Value)], name: &Rc<str>) -> Option<&'a Value> {
    // interned names: the same address is the same name
    let p = name.as_ptr();
    if let Some((_, v)) = entries.iter().rev().find(|(k, _)| k.as_ptr() == p && k.len() == name.len()) {
        return Some(v);
    }
    // a name that was not interned (any scope built outside set_scope): compare the text
    entries.iter().rev().find(|(k, _)| **k == **name).map(|(_, v)| v)
}

fn lookup(env: Env, name: &Rc<str>) -> Option<Value> {
    // the same rule as find(): interned names by address, then by text
    let p = name.as_ptr();
    let local = env.names.iter().rposition(|k| k.as_ptr() == p && k.len() == name.len()).or_else(|| env.names.iter().rposition(|k| **k == **name));
    match local {
        Some(i) => Some(env.values[i].clone()),
        None => find(env.base, name).cloned(),
    }
}

/// Identifier resolution: scope first, then the few globals Reel supports.
fn ident(env: Env, name: &Rc<str>) -> R<Value> {
    if let Some(v) = lookup(env, name) {
        return Ok(v);
    }
    match builtins::global(name) {
        Some(v) => Ok(v),
        None => js(format!("{} is not defined", name)),
    }
}

pub fn to_string(v: &Value) -> R<String> {
    Ok(match v {
        Value::Undef => "undefined".into(),
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Num(n) => num_to_string(*n),
        Value::Str(s) => s.to_string(),
        Value::Arr(a) => {
            if crate::stack::exhausted() {
                return js(crate::stack::OVERFLOW);
            }
            let items = a.borrow().clone();
            let mut parts = Vec::with_capacity(items.len());
            for it in &items {
                parts.push(if it.is_nullish() { String::new() } else { to_string(it)? });
            }
            parts.join(",")
        }
        Value::Obj(_) => "[object Object]".into(),
        Value::Func(c) => c.src.to_string(),
        Value::Native(n) => builtins::native_source(n),
    })
}

pub fn to_primitive(v: &Value) -> R<Value> {
    Ok(match v {
        Value::Arr(_) | Value::Obj(_) | Value::Func(_) | Value::Native(_) => Value::Str(JsStr::from(to_string(v)?)),
        other => other.clone(),
    })
}

pub fn to_number(v: &Value) -> R<f64> {
    Ok(match v {
        Value::Undef => f64::NAN,
        Value::Null => 0.0,
        Value::Bool(b) => *b as u8 as f64,
        Value::Num(n) => *n,
        Value::Str(s) => str_to_num(s),
        other => match &to_primitive(other)? {
            Value::Str(s) => str_to_num(s),
            _ => f64::NAN,
        },
    })
}

fn loose_eq(a: &Value, b: &Value) -> R<bool> {
    use Value::*;
    let objlike = |v: &Value| matches!(v, Arr(_) | Obj(_) | Func(_) | Native(_));
    Ok(match (a, b) {
        (Undef | Null, Undef | Null) => true,
        (Undef | Null, _) | (_, Undef | Null) => false,
        (Num(_), Str(_)) | (Str(_), Num(_)) => to_number(a)? == to_number(b)?,
        (Bool(_), _) => loose_eq(&Num(to_number(a)?), b)?,
        (_, Bool(_)) => loose_eq(a, &Num(to_number(b)?))?,
        _ if objlike(a) && matches!(b, Num(_) | Str(_)) => loose_eq(&to_primitive(a)?, b)?,
        _ if objlike(b) && matches!(a, Num(_) | Str(_)) => loose_eq(a, &to_primitive(b)?)?,
        _ => strict_eq(a, b),
    })
}

fn add(a: &Value, b: &Value) -> R<Value> {
    if let (Value::Num(x), Value::Num(y)) = (a, b) {
        return Ok(Value::Num(x + y));
    }
    let pa = to_primitive(a)?;
    let pb = to_primitive(b)?;
    if matches!(pa, Value::Str(_)) || matches!(pb, Value::Str(_)) {
        let x = match &pa {
            Value::Str(s) => s.clone(),
            other => JsStr::from(to_string(other)?),
        };
        let y = match &pb {
            Value::Str(s) => s.clone(),
            other => JsStr::from(to_string(other)?),
        };
        return Ok(Value::Str(JsStr::concat(&x, &y)));
    }
    Ok(Value::Num(to_number(&pa)? + to_number(&pb)?))
}

fn compare(a: &Value, b: &Value) -> R<Option<std::cmp::Ordering>> {
    let pa = to_primitive(a)?;
    let pb = to_primitive(b)?;
    if let (Value::Str(x), Value::Str(y)) = (&pa, &pb) {
        return Ok(Some(str_cmp(x, y)));
    }
    let (x, y) = (to_number(&pa)?, to_number(&pb)?);
    Ok(x.partial_cmp(&y))
}

#[inline(never)]
pub fn binary(op: Bin, a: &Value, b: &Value) -> R<Value> {
    use std::cmp::Ordering::*;
    Ok(match op {
        Bin::Add => return add(a, b),
        Bin::Sub => Value::Num(to_number(a)? - to_number(b)?),
        Bin::Mul => Value::Num(to_number(a)? * to_number(b)?),
        Bin::Div => Value::Num(to_number(a)? / to_number(b)?),
        Bin::Rem => Value::Num(to_number(a)? % to_number(b)?),
        Bin::Exp => Value::Num(builtins::pow(to_number(a)?, to_number(b)?)),
        Bin::Eq => Value::Bool(loose_eq(a, b)?),
        Bin::Ne => Value::Bool(!loose_eq(a, b)?),
        Bin::StrictEq => Value::Bool(strict_eq(a, b)),
        Bin::StrictNe => Value::Bool(!strict_eq(a, b)),
        Bin::Lt => Value::Bool(compare(a, b)? == Some(Less)),
        Bin::Gt => Value::Bool(compare(a, b)? == Some(Greater)),
        Bin::Le => Value::Bool(matches!(compare(a, b)?, Some(Less) | Some(Equal))),
        Bin::Ge => Value::Bool(matches!(compare(a, b)?, Some(Greater) | Some(Equal))),
        Bin::BitAnd => Value::Num((to_int32(to_number(a)?) & to_int32(to_number(b)?)) as f64),
        Bin::BitOr => Value::Num((to_int32(to_number(a)?) | to_int32(to_number(b)?)) as f64),
        Bin::BitXor => Value::Num((to_int32(to_number(a)?) ^ to_int32(to_number(b)?)) as f64),
        Bin::Shl => Value::Num((to_int32(to_number(a)?).wrapping_shl(to_int32(to_number(b)?) as u32 & 31)) as f64),
        Bin::Shr => Value::Num((to_int32(to_number(a)?) >> (to_int32(to_number(b)?) as u32 & 31)) as f64),
        Bin::UShr => Value::Num(((to_int32(to_number(a)?) as u32) >> (to_int32(to_number(b)?) as u32 & 31)) as f64),
        Bin::In => match b {
            Value::Arr(arr) => {
                let key = to_string(a)?;
                let len = arr.borrow().len();
                Value::Bool(key.parse::<usize>().map(|i| i < len && i.to_string() == key).unwrap_or(false) || key == "length")
            }
            Value::Obj(o) => Value::Bool(o.borrow().get(&to_string(a)?).is_some()),
            _ => return js(format!("Cannot use 'in' operator to search for '{}' in {}", to_string(a)?, to_string(b)?)),
        },
    })
}

/// Calls a function value (an arrow function or a built-in) with the given arguments.
pub fn call_callable(f: &Value, args: &[Value], cx: &mut Ctx) -> R<Value> {
    call_value(f, args, cx, "value")
}

fn call_value(f: &Value, args: &[Value], cx: &mut Ctx, text: &str) -> R<Value> {
    match f {
        Value::Func(c) => call_closure(c, args, cx),
        Value::Native(n) => builtins::call_native(n, args.to_vec(), cx),
        _ => js(format!("{} is not a function", text)),
    }
}

pub fn call_closure(c: &Closure, args: &[Value], cx: &mut Ctx) -> R<Value> {
    cx.tick()?;
    let n = c.params.len();
    // a parameter with no argument is undefined
    let padded: Vec<Value>;
    let values: &[Value] = if args.len() >= n {
        &args[..n]
    } else {
        padded = (0..n).map(|i| args.get(i).cloned().unwrap_or(Value::Undef)).collect();
        &padded
    };
    eval_env(&c.body, Env { names: &c.params, values, base: &c.scope }, cx)
}

/// Text of a callee for "x is not a function" (V8 prints the source of simple callees).
fn callee_text(e: &Expr) -> String {
    match e {
        Expr::Ident(n) => n.to_string(),
        Expr::Member(o, n, _) => format!("{}.{}", callee_text(o), n),
        Expr::Group(inner) => callee_text(inner),
        _ => "expression".into(),
    }
}

/// Evaluates a chain element; None means an optional `?.` short-circuited the chain.
#[inline(never)]
fn eval_chain(e: &Expr, env: Env, cx: &mut Ctx) -> R<Option<Value>> {
    if crate::stack::exhausted() {
        return js(crate::stack::OVERFLOW);
    }
    match e {
        Expr::Member(obj, name, optional) => {
            let Some(base) = eval_chain(obj, env, cx)? else { return Ok(None) };
            if *optional && base.is_nullish() {
                return Ok(None);
            }
            Ok(Some(builtins::get_prop(&base, name)?))
        }
        Expr::Index(obj, key, optional) => {
            let Some(base) = eval_chain(obj, env, cx)? else { return Ok(None) };
            if *optional && base.is_nullish() {
                return Ok(None);
            }
            let k = eval_env(key, env, cx)?;
            Ok(Some(builtins::get_index(&base, &k)?))
        }
        Expr::Call(callee, args, optional) => {
            if let Expr::Member(obj, name, mopt) = &**callee {
                let Some(recv) = eval_chain(obj, env, cx)? else { return Ok(None) };
                if *mopt && recv.is_nullish() {
                    return Ok(None);
                }
                if recv.is_nullish() {
                    return js(format!("Cannot read properties of {} (reading '{}')", if matches!(recv, Value::Null) { "null" } else { "undefined" }, name));
                }
                let argv = eval_args(args, env, cx)?;
                return Ok(Some(builtins::call_method(&recv, name, argv, cx)?));
            }
            let Some(f) = eval_chain(callee, env, cx)? else { return Ok(None) };
            if *optional && f.is_nullish() {
                return Ok(None);
            }
            let argv = eval_args(args, env, cx)?;
            Ok(Some(call_value(&f, &argv, cx, &callee_text(callee))?))
        }
        other => Ok(Some(eval_env(other, env, cx)?)),
    }
}

fn eval_args(args: &[Expr], env: Env, cx: &mut Ctx) -> R<Vec<Value>> {
    let mut out = Vec::with_capacity(args.len());
    for a in args {
        out.push(eval_env(a, env, cx)?);
    }
    Ok(out)
}

pub fn eval(e: &Expr, scope: &Scope, cx: &mut Ctx) -> R<Value> {
    eval_env(e, Env { names: &[], values: &[], base: scope }, cx)
}

/// The hot forms are handled here; the rest in eval_other (kept out of this frame).
fn eval_env(e: &Expr, env: Env, cx: &mut Ctx) -> R<Value> {
    cx.tick()?;
    // every 32 steps: each level of this recursion takes a step, so the stack grows by at most 32 levels between checks
    if cx.steps & 31 == 0 && crate::stack::exhausted() {
        return js(crate::stack::OVERFLOW);
    }
    match e {
        Expr::Lit(v) => Ok(v.clone()),
        Expr::Ident(n) => ident(env, n),
        Expr::Member(..) | Expr::Index(..) | Expr::Call(..) => Ok(eval_chain(e, env, cx)?.unwrap_or(Value::Undef)),
        Expr::Group(x) => eval_env(x, env, cx),
        Expr::Bin(op, a, b) => match (eval_env(a, env, cx)?, eval_env(b, env, cx)?) {
            (Value::Num(x), Value::Num(y)) => match num_op(*op, x, y) {
                Some(v) => Ok(v),
                None => binary(*op, &Value::Num(x), &Value::Num(y)),
            },
            (av, bv) => binary(*op, &av, &bv),
        },
        _ => eval_other(e, env, cx),
    }
}

/// Both operands numbers: the result without the general conversions (same values as binary()).
#[inline]
fn num_op(op: Bin, x: f64, y: f64) -> Option<Value> {
    Some(match op {
        Bin::Add => Value::Num(x + y),
        Bin::Sub => Value::Num(x - y),
        Bin::Mul => Value::Num(x * y),
        Bin::Div => Value::Num(x / y),
        Bin::Rem => Value::Num(x % y),
        Bin::Lt => Value::Bool(x < y),
        Bin::Gt => Value::Bool(x > y),
        Bin::Le => Value::Bool(x <= y),
        Bin::Ge => Value::Bool(x >= y),
        Bin::StrictEq => Value::Bool(x == y),
        Bin::StrictNe => Value::Bool(x != y),
        _ => return None,
    })
}

#[inline(never)]
fn eval_other(e: &Expr, env: Env, cx: &mut Ctx) -> R<Value> {
    Ok(match e {
        Expr::Lit(_) | Expr::Ident(_) | Expr::Member(..) | Expr::Index(..) | Expr::Call(..) | Expr::Group(_) | Expr::Bin(..) => unreachable!("handled by eval_env"),
        Expr::Template(parts, exprs) => {
            let mut s = String::new();
            for (i, p) in parts.iter().enumerate() {
                s.push_str(p);
                if let Some(x) = exprs.get(i) {
                    s.push_str(&to_string(&eval_env(x, env, cx)?)?);
                }
            }
            Value::Str(JsStr::from(s))
        }
        Expr::Array(items) => {
            let mut out = vec![];
            for (spread, x) in items {
                let v = eval_env(x, env, cx)?;
                if *spread {
                    match &v {
                        Value::Arr(a) => out.extend(a.borrow().iter().cloned()),
                        Value::Str(s) => out.extend(s.chars().map(|c| Value::Str(JsStr::from(c.to_string())))),
                        _ => return js(format!("{} is not iterable", to_string(&v).unwrap_or_else(|_| "value".into()))),
                    }
                } else {
                    out.push(v);
                }
            }
            Value::Arr(Rc::new(std::cell::RefCell::new(out)))
        }
        Expr::Object(props) => {
            let mut o = Obj::default();
            for (k, x) in props {
                let v = eval_env(x, env, cx)?;
                o.set(k.clone(), v);
            }
            Value::Obj(Rc::new(std::cell::RefCell::new(o)))
        }
        Expr::Un(op, x) => match op {
            Un::Typeof => {
                let mut target: &Expr = x;
                while let Expr::Group(inner) = target {
                    target = inner;
                }
                if let Expr::Ident(n) = target {
                    if lookup(env, n).is_none() && builtins::global(n).is_none() {
                        return Ok(Value::str("undefined"));
                    }
                }
                Value::str(eval_env(x, env, cx)?.type_of())
            }
            Un::Void => {
                eval_env(x, env, cx)?;
                Value::Undef
            }
            Un::Not => Value::Bool(!eval_env(x, env, cx)?.truthy()),
            Un::Neg => Value::Num(-to_number(&eval_env(x, env, cx)?)?),
            Un::Plus => Value::Num(to_number(&eval_env(x, env, cx)?)?),
            Un::BitNot => Value::Num(!to_int32(to_number(&eval_env(x, env, cx)?)?) as f64),
        },
        Expr::Log(op, a, b) => {
            let av = eval_env(a, env, cx)?;
            match op {
                Log::And => if av.truthy() { eval_env(b, env, cx)? } else { av },
                Log::Or => if av.truthy() { av } else { eval_env(b, env, cx)? },
                Log::Nullish => if av.is_nullish() { eval_env(b, env, cx)? } else { av },
            }
        }
        Expr::Cond(c, a, b) => {
            if eval_env(c, env, cx)?.truthy() { eval_env(a, env, cx)? } else { eval_env(b, env, cx)? }
        }
        Expr::Arrow(params, body, src) => {
            let mut captured = env.base.clone();
            captured.extend(env.names.iter().cloned().zip(env.values.iter().cloned()));
            Value::Func(Rc::new(Closure { params: params.clone(), body: body.clone(), scope: Rc::new(captured), src: src.clone() }))
        }
        Expr::PrefixCall(x) => {
            eval_env(x, env, cx)?;
            return js("Invalid left-hand side expression in prefix operation");
        }
        Expr::Comma(items) => {
            let mut last = Value::Undef;
            for x in items {
                last = eval_env(x, env, cx)?;
            }
            last
        }
    })
}
