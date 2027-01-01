import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guessLanguage } from './guess-language.js';

// [name, text, expected id, expected sure]
const CASES = [
  ['python print alone', 'print(1)\n', 'python', true],
  ['python print of a string', 'print("hello")', 'python', true],
  ['python def with main guard', 'def add(a, b):\n    return a + b\n\nif __name__ == "__main__":\n    print(add(1, 2))\n', 'python', true],
  ['python import os', 'import os\n\nprint(os.getcwd())\n', 'python', true],
  ['python from import', 'from math import sqrt\nx = sqrt(16)\n', 'python', true],
  ['python async main', 'import asyncio\n\nasync def main():\n    await asyncio.sleep(1)\n', 'python', true],
  ['python class', 'class Dog:\n    def __init__(self, name):\n        self.name = name\n', 'python', true],
  ['python loop', 'for i in range(3):\n    print(i)\n', 'python', true],
  ['python with html in a string', 'html = """<!DOCTYPE html>\n<html><body><div>hi</div></body></html>"""\n\ndef show():\n    print(html)\n', 'python', true],
  ['python with sql in a string', 'import sqlite3\ndb = sqlite3.connect(":memory:")\ndef rows():\n    return db.execute("SELECT * FROM users").fetchall()\n', 'python', true],
  ['python comment that mentions js', '# console.log("x");\nx = 1\nprint(x)\n', 'python', true],
  ['python decorator and def', '@app.route("/")\ndef index():\n    return "hi"\n', 'python', true],
  ['javascript console log', 'console.log("hi");\n', 'javascript', true],
  ['javascript loop', 'let total = 0;\nfor (let i = 0; i < 3; i++) {\n  total += i;\n}\nconsole.log(total);\n', 'javascript', true],
  ['javascript require', 'const fs = require("fs");\nconst data = fs.readFileSync("a.txt");\n', 'javascript', true],
  ['javascript function', 'function add(a, b) {\n  return a + b;\n}\n', 'javascript', true],
  ['javascript with sql in a string', 'const q = "SELECT * FROM users";\nconsole.log(q);\n', 'javascript', true],
  ['javascript with sql in a template', 'const q = `SELECT * FROM users WHERE id = ${id}`;\nconsole.log(q);\n', 'javascript', true],
  ['javascript arrow', 'const add = (a, b) => a + b;\nconsole.log(add(1, 2));\n', 'javascript', true],
  ['javascript dom', 'document.getElementById("app").textContent = "hi";\n', 'javascript', true],
  ['typescript annotations', 'function greet(name: string): string {\n  return "hi " + name;\n}\nconsole.log(greet("a"));\n', 'typescript', true],
  ['typescript interface', 'interface User {\n  id: number;\n  name: string;\n}\nconst u: User = { id: 1, name: "a" };\n', 'typescript', true],
  ['c with stdio', '#include <stdio.h>\n\nint main(void) {\n  printf("hi\\n");\n  return 0;\n}\n', 'c', true],
  ['c with a comment about c++', '// uses std::cout in C++\n#include <stdio.h>\nint main(void) { printf("x"); return 0; }\n', 'c', true],
  ['c with a local include', '#include "util.h"\n#include <stdlib.h>\nint main(void) {\n  int *p = malloc(4);\n  free(p);\n  return 0;\n}\n', 'c', true],
  ['cpp with iostream', '#include <iostream>\n\nint main() {\n  std::cout << "hi" << std::endl;\n}\n', 'cpp', true],
  ['cpp with stdio and cout', '#include <stdio.h>\nint main() {\n  std::cout << 1;\n  return 0;\n}\n', 'cpp', true],
  ['cpp with a class', 'class Box {\npublic:\n  int size;\n};\n', 'cpp', true],
  ['java main', 'public class Main {\n  public static void main(String[] args) {\n    System.out.println("hi");\n  }\n}\n', 'java', true],
  ['java import with semicolon', 'import java.util.List;\n\nclass A {}\n', 'java', true],
  ['csharp console', 'using System;\n\nConsole.WriteLine("hi");\n', 'csharp', true],
  ['csharp main', 'class P {\n  static void Main(string[] args) {\n    Console.WriteLine("hi");\n  }\n}\n', 'csharp', true],
  ['go package main', 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("hi")\n}\n', 'go', true],
  ['rust main', 'fn main() {\n    let mut x = 5;\n    println!("{}", x);\n}\n', 'rust', true],
  ['kotlin main', 'fun main() {\n    val name = "Kotlin"\n    println("Hello, $name")\n}\n', 'kotlin', true],
  ['swift import', 'import Foundation\n\nlet x = 5\nprint(x)\n', 'swift', true],
  ['php open tag', '<?php\necho "hi";\n', 'php', true],
  ['ruby puts', 'puts "hi"\n', 'ruby', true],
  ['ruby def and end', 'def hello\n  puts "hi"\nend\nhello\n', 'ruby', true],
  ['bash shebang', '#!/bin/bash\necho "hi"\n', 'bash', true],
  ['bash for loop without shebang', 'for f in *.txt; do\n  echo "$f"\ndone\n', 'bash', true],
  ['bash with python -c', 'set -e\npython3 -c "import os; print(os.getcwd())"\necho done\n', 'bash', true],
  ['sql create and insert', "CREATE TABLE users (\n  id INTEGER PRIMARY KEY,\n  name TEXT\n);\nINSERT INTO users VALUES (1, 'a');\n", 'sql', true],
  ['sql lowercase select', 'select * from users;\n', 'sql', true],
  ['html with doctype', '<!DOCTYPE html>\n<html>\n<head><title>Hi</title></head>\n<body><h1>Hi</h1></body>\n</html>\n', 'html', true],
  ['html with a script tag and no doctype', '<div id="app"></div>\n<script>\n  document.getElementById("app").textContent = "hi";\n</script>\n', 'html', true],
  ['html line with whole elements', '<h1>Hello</h1>\n<p>Welcome</p>\n', 'html', true],
  ['html opening tag with no closing tag is not a guess', 'Hello there\n<p>Welcome', null, false],
  ['perl with use strict', 'use strict;\nmy $name = "world";\nprint "Hello, $name\\n";\n', 'perl', true],
  ['lua with then', 'local x = 5\nif x > 3 then\n  print(x)\nend\n', 'lua', true],
  ['racket with lang line', '#lang racket\n(displayln "hi")\n', 'racket', true],
  ['clojure defn', '(defn greet [name]\n  (println "hi" name))\n', 'clojure', true],
  ['haskell main', 'main :: IO ()\nmain = putStrLn "hi"\n', 'haskell', true],
  ['elixir module', 'defmodule Hello do\n  def hi, do: IO.puts("hi")\nend\n', 'elixir', true],
  ['erlang module', '-module(hello).\n-export([start/0]).\nstart() -> io:format("hi~n").\n', 'erlang', true],
  ['r assignment', 'x <- c(1, 2, 3)\nprint(mean(x))\n', 'r', true],
  ['ocaml let unit', 'let () =\n  print_endline "hi"\n', 'ocaml', true],
  ['fsharp printfn', 'let x = 5\nprintfn "%d" x\n', 'fsharp', true],
  ['dart import', "import 'dart:io';\nvoid main() {\n  print('hi');\n}\n", 'dart', true],
  ['groovy', 'def name = "x"\nprintln "hi $name"\n', 'groovy', false],
  ['fortran program', "program hello\n  print *, 'Hello'\nend program hello\n", 'fortran', true],
  ['powershell write-host', 'Write-Host "hi"\n', 'powershell', true],
  ['julia macros', 'function f(x)\n  return x + 1\nend\n@printf("%d\\n", f(1))\n', 'julia', true],
  ['zig import', 'const std = @import("std");\npub fn main() !void {\n    std.debug.print("hi\\n", .{});\n}\n', 'zig', true],
  ['nim proc', 'proc greet(name: string) =\n  echo "hi ", name\n', 'nim', true],
  ['lua local with spaces beats python print', 'local x = 5\nprint(x)\n', 'lua', true],
  ['lua numeric for with do', 'for i = 1, 3 do\n  print(i)\nend\n', 'lua', true],
  ['lua function header with concat', 'function greet(name)\n  print("Hi " .. name)\nend\n', 'lua', true],
  ['python print with semicolon is only a hint', 'print("a");\n', 'python', false],
  ['python print without parentheses is only a hint', 'print "hi"\n', 'python', false],
  ['python spaced assignments are only a hint', 'x = 1\ny = 2\nx + y\n', 'python', false],
  ['bash ls with a flag and cd with a path', 'ls -la\ncd /tmp\n', 'bash', true],
  ['bash echo of bare words', 'echo hello\n', 'bash', true],
  ['bash quoted echo is only a hint', 'echo "hello"\n', 'bash', false],
  ['python one-line for with a body', 'for i in range(3): print("main.py", i)\n', 'python', true],
  ['python one-line while and if', 'while True: print("x")\nif x > 1: print(x)\n', 'python', true],
  ['python semicolon import is not java', 'import math; print(math.pi)\n', 'python', true],
  ['a one-name import with a semicolon is python, not java', 'import math;\nclass A {}\n', 'python', true],
  ['json object is not a language', '{\n  "name": "kiln",\n  "tags": ["a", "b"],\n  "type": "string"\n}\n', null, false],
  ['markdown is not a language', '# Notes\n\n- first item\n- second item\n\nSome text here.\n', null, false],
  ['markdown with a fenced python block', '# Example\n\n```python\nprint(1)\n```\n', null, false],
  ['plain english', 'This is a note about my week. It was fine.\n', null, false],
  ['empty text', '', null, false],
  ['whitespace only', '   \n\t\n  ', null, false],
];

for (const [name, text, id, sure] of CASES) {
  test(`guessLanguage: ${name}`, () => {
    assert.deepEqual(guessLanguage(text), { id, sure });
  });
}

test('guessLanguage: a shebang names the language even with no other code', () => {
  assert.deepEqual(guessLanguage('#!/usr/bin/env node\n'), { id: 'javascript', sure: true });
  assert.deepEqual(guessLanguage('#!/usr/bin/env python3.12\n'), { id: 'python', sure: true });
});

test('guessLanguage: a 1 MB text is read quickly and only its first lines count', () => {
  const big = 'print(1)\n'.repeat(120000);
  const start = Date.now();
  assert.deepEqual(guessLanguage(big), { id: 'python', sure: true });
  const longLine = 'x = "'.repeat(200000);
  assert.deepEqual(guessLanguage(longLine), { id: null, sure: false });
  assert.ok(Date.now() - start < 1000, 'took too long');
});

test('guessLanguage: no input shape makes it throw', () => {
  assert.deepEqual(guessLanguage(undefined), { id: null, sure: false });
  assert.deepEqual(guessLanguage('"'.repeat(5000) + '\n'.repeat(300)), { id: null, sure: false });
});

test('guessLanguage: asking for input is Python', () => {
  for (const s of ['n = input("Your name? ")', 'age = int(input("Age: "))', 'x=float(input())']) assert.deepEqual(guessLanguage(s), { id: 'python', sure: true }, s);
  assert.notDeepEqual(guessLanguage('const n = input("x");'), { id: 'python', sure: true });
});
