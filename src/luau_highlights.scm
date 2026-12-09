; Luau highlights for Umbra, adapted from tree-sitter-grammars/tree-sitter-luau
; (Copyright (c) the tree-sitter-luau authors, MIT License).
; GPUI keeps the FIRST capture for a node, so specific patterns come before general ones,
; and capture names are the ones Umbra's themes define.

; Comments
((comment) @comment.doc
  (#match? @comment.doc "^---"))
((comment) @comment.doc
  (#match? @comment.doc "^--\\s?@"))
(comment) @comment
(hash_bang_line) @preproc

; Literals
(escape_sequence) @string.escape
(interpolation ["{" "}"] @punctuation.special)
(string) @string
(number) @number
[(true) (false)] @boolean
(nil) @constant
(vararg_expression) @variable.special

; Keywords
[
  "return" "local" "type" "export" "function" "end" "do" "while" "repeat" "until"
  "for" "in" "if" "then" "else" "elseif" "and" "or" "not" "typeof"
] @keyword
[(break_statement) (continue_statement)] @keyword

; Types
(builtin_type) @type
(type (identifier) @type)
(type (generic_type (identifier) @type))
(type_definition name: (_) @type)
(literal_type) @string

; Function names (before members, so `a.b()` colors as a call)
(function_declaration name: (identifier) @function)
(function_declaration name: (dot_index_expression field: (identifier) @function))
(function_declaration name: (method_index_expression method: (identifier) @function))
((function_call name: (identifier) @variable.special)
  (#any-of? @variable.special
    "assert" "collectgarbage" "error" "getfenv" "getmetatable" "ipairs" "loadstring" "next"
    "pairs" "pcall" "print" "rawequal" "rawget" "rawlen" "rawset" "require" "select" "setfenv"
    "setmetatable" "tonumber" "tostring" "type" "unpack" "xpcall" "typeof" "warn" "tick" "time"
    "wait" "delay" "spawn" "newproxy" "gcinfo" "elapsedTime" "settings" "UserSettings"))
(function_call name: (identifier) @function)
(function_call name: (dot_index_expression field: (identifier) @function))
(method_index_expression method: (identifier) @function)

; Roblox and Luau globals
((identifier) @variable.special
  (#any-of? @variable.special
    "self" "game" "workspace" "script" "plugin" "shared" "_G" "_VERSION" "Enum"
    "math" "string" "table" "task" "coroutine" "debug" "os" "utf8" "bit32" "buffer" "vector"))

; Members
(field name: (identifier) @property)
(dot_index_expression field: (identifier) @property)
(object_type (identifier) @property)
(attribute (identifier) @attribute)

; Naming conventions
((identifier) @constant
  (#match? @constant "^[A-Z][A-Z_0-9]+$"))
((identifier) @type
  (#match? @type "^[A-Z]"))

; Operators and punctuation
[
  "+" "-" "*" "/" "%" "^" "#" "==" "~=" "<=" ">=" "<" ">" "=" "&" "|" "?" "//" ".."
  "+=" "-=" "*=" "/=" "%=" "^=" "..=" "//=" "->" "::"
] @operator
[";" ":" "," "."] @punctuation.delimiter
["(" ")" "[" "]" "{" "}"] @punctuation.bracket
