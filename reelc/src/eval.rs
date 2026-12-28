//! Evaluates the expression AST with JS semantics over the values in value.rs. Own-property lookups
//! only; a step counter bounds every run (the caller maps Limit to a compile error).
use crate::builtins;
use crate::expr::{Bin, Expr, Log, Un};
use crate::value::*;
use std::rc::Rc;

pub type Scope = Vec<(Rc<str>, Value)>;

pub struct Closure {
    pub params: Vec<Rc<str>>,
    pub body: Rc<Expr>,
    pub scope: Scope,
    pub src: Rc<str>,
}

/// Js: an error a JS expression would throw (message as V8 words it). Limit: a resource limit.
#[derive(Debug)]
pub enum Ex {
    Js(String),
    Limit(String),
}

pub type R<T> = Result<T, Ex>;

pub fn js<T>(msg: impl Into<String>) -> R<T> {
    Err(Ex::Js(msg.into()))
}

pub struct Ctx {
    pub steps: u64,
    pub max_steps: u64,
}

impl Ctx {
    pub fn tick(&mut self) -> R<()> {
        self.steps += 1;
        if self.steps > self.max_steps {
            return Err(Ex::Limit(format!("expression steps exceed the limit of {}", self.max_steps)));
        }
        Ok(())
    }
}

pub fn lookup(scope: &Scope, name: &str) -> Option<Value> {
    scope.iter().rev().find(|(k, _)| &**k == name).map(|(_, v)| v.clone())
}

/// Identifier resolution: scope first, then the few globals Reel supports.
fn ident(scope: &Scope, name: &str) -> R<Value> {
    if let Some(v) = lookup(scope, name) {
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
        Value::Arr(_) | Value::Obj(_) | Value::Func(_) | Value::Native(_) => Value::Str(Rc::from(to_string(v)?.as_str())),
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
        other => match to_primitive(other)? {
            Value::Str(s) => str_to_num(&s),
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
        let mut s = to_string(&pa)?;
        s.push_str(&to_string(&pb)?);
        return Ok(Value::Str(Rc::from(s.as_str())));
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
pub fn call_callable(f: &Value, args: Vec<Value>, cx: &mut Ctx) -> R<Value> {
    call_value(f, args, cx, "value")
}

fn call_value(f: &Value, args: Vec<Value>, cx: &mut Ctx, text: &str) -> R<Value> {
    match f {
        Value::Func(c) => call_closure(c, args, cx),
        Value::Native(n) => builtins::call_native(n, args, cx),
        _ => js(format!("{} is not a function", text)),
    }
}

pub fn call_closure(c: &Closure, args: Vec<Value>, cx: &mut Ctx) -> R<Value> {
    cx.tick()?;
    let mut scope = c.scope.clone();
    let mut it = args.into_iter();
    for p in &c.params {
        scope.push((p.clone(), it.next().unwrap_or(Value::Undef)));
    }
    eval(&c.body, &scope, cx)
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
fn eval_chain(e: &Expr, scope: &Scope, cx: &mut Ctx) -> R<Option<Value>> {
    match e {
        Expr::Member(obj, name, optional) => {
            let Some(base) = eval_chain(obj, scope, cx)? else { return Ok(None) };
            if *optional && base.is_nullish() {
                return Ok(None);
            }
            Ok(Some(builtins::get_prop(&base, name)?))
        }
        Expr::Index(obj, key, optional) => {
            let Some(base) = eval_chain(obj, scope, cx)? else { return Ok(None) };
            if *optional && base.is_nullish() {
                return Ok(None);
            }
            let k = eval(key, scope, cx)?;
            Ok(Some(builtins::get_index(&base, &k)?))
        }
        Expr::Call(callee, args, optional) => {
            if let Expr::Member(obj, name, mopt) = &**callee {
                let Some(recv) = eval_chain(obj, scope, cx)? else { return Ok(None) };
                if *mopt && recv.is_nullish() {
                    return Ok(None);
                }
                if recv.is_nullish() {
                    return js(format!("Cannot read properties of {} (reading '{}')", if matches!(recv, Value::Null) { "null" } else { "undefined" }, name));
                }
                let argv = eval_args(args, scope, cx)?;
                return Ok(Some(builtins::call_method(&recv, name, argv, cx)?));
            }
            let Some(f) = eval_chain(callee, scope, cx)? else { return Ok(None) };
            if *optional && f.is_nullish() {
                return Ok(None);
            }
            let argv = eval_args(args, scope, cx)?;
            Ok(Some(call_value(&f, argv, cx, &callee_text(callee))?))
        }
        other => Ok(Some(eval(other, scope, cx)?)),
    }
}

fn eval_args(args: &[Expr], scope: &Scope, cx: &mut Ctx) -> R<Vec<Value>> {
    let mut out = Vec::with_capacity(args.len());
    for a in args {
        out.push(eval(a, scope, cx)?);
    }
    Ok(out)
}

pub fn eval(e: &Expr, scope: &Scope, cx: &mut Ctx) -> R<Value> {
    cx.tick()?;
    Ok(match e {
        Expr::Lit(v) => v.clone(),
        Expr::Ident(n) => ident(scope, n)?,
        Expr::Template(parts, exprs) => {
            let mut s = String::new();
            for (i, p) in parts.iter().enumerate() {
                s.push_str(p);
                if let Some(x) = exprs.get(i) {
                    s.push_str(&to_string(&eval(x, scope, cx)?)?);
                }
            }
            Value::Str(Rc::from(s.as_str()))
        }
        Expr::Array(items) => {
            let mut out = vec![];
            for (spread, x) in items {
                let v = eval(x, scope, cx)?;
                if *spread {
                    match &v {
                        Value::Arr(a) => out.extend(a.borrow().iter().cloned()),
                        Value::Str(s) => out.extend(s.chars().map(|c| Value::Str(Rc::from(c.to_string().as_str())))),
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
                let v = eval(x, scope, cx)?;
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
                    if lookup(scope, n).is_none() && builtins::global(n).is_none() {
                        return Ok(Value::str("undefined"));
                    }
                }
                Value::str(eval(x, scope, cx)?.type_of())
            }
            Un::Void => {
                eval(x, scope, cx)?;
                Value::Undef
            }
            Un::Not => Value::Bool(!eval(x, scope, cx)?.truthy()),
            Un::Neg => Value::Num(-to_number(&eval(x, scope, cx)?)?),
            Un::Plus => Value::Num(to_number(&eval(x, scope, cx)?)?),
            Un::BitNot => Value::Num(!to_int32(to_number(&eval(x, scope, cx)?)?) as f64),
        },
        Expr::Bin(op, a, b) => {
            let av = eval(a, scope, cx)?;
            let bv = eval(b, scope, cx)?;
            binary(*op, &av, &bv)?
        }
        Expr::Log(op, a, b) => {
            let av = eval(a, scope, cx)?;
            match op {
                Log::And => if av.truthy() { eval(b, scope, cx)? } else { av },
                Log::Or => if av.truthy() { av } else { eval(b, scope, cx)? },
                Log::Nullish => if av.is_nullish() { eval(b, scope, cx)? } else { av },
            }
        }
        Expr::Cond(c, a, b) => {
            if eval(c, scope, cx)?.truthy() { eval(a, scope, cx)? } else { eval(b, scope, cx)? }
        }
        Expr::Member(..) | Expr::Index(..) | Expr::Call(..) => eval_chain(e, scope, cx)?.unwrap_or(Value::Undef),
        Expr::Group(x) => eval(x, scope, cx)?,
        Expr::Arrow(params, body, src) => Value::Func(Rc::new(Closure {
            params: params.clone(),
            body: body.clone(),
            scope: scope.clone(),
            src: src.clone(),
        })),
        Expr::Comma(items) => {
            let mut last = Value::Undef;
            for x in items {
                last = eval(x, scope, cx)?;
            }
            last
        }
    })
}
