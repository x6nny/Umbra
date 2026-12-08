/*
 * MCP tool definitions exposed by Umbra. The editor window implements them (src/js/mcp.js).
 * Paths are relative to the folder open in the editor, with forward slashes (e.g. "src/server/main.server.luau").
 */
const S = (props, required) => ({ type: 'object', properties: props || {}, required: required || [], additionalProperties: false });
const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'integer', description });
const bool = (description) => ({ type: 'boolean', description });

const TOOLS = [
  {
    name: 'get_workspace',
    title: 'Get workspace',
    description: 'Get the folder open in Umbra, its project type (Rojo / roblox-ts), the open tabs (with unsaved state), the active file and Rojo status. Call this first.',
    inputSchema: S(),
    annotations: { readOnlyHint: true }
  },
  {
    name: 'list_files',
    title: 'List files',
    description: 'List files in the open project. Skips node_modules and .git. Use pattern to filter, e.g. "*.luau" or "server".',
    inputSchema: S({ path: str('Folder to list, relative to the project root. Default: the root.'), pattern: str('Optional filter: a glob like *.luau or text the path must contain.'), recursive: bool('List subfolders too (default true).') }),
    annotations: { readOnlyHint: true }
  },
  {
    name: 'read_file',
    title: 'Read file',
    description: 'Read a file from the project. If the file is open in the editor, returns the current (possibly unsaved) text. Lines are numbered from 1.',
    inputSchema: S({ path: str('File path relative to the project root.'), start_line: num('First line to return (1-based).'), end_line: num('Last line to return (inclusive).') }, ['path']),
    annotations: { readOnlyHint: true }
  },
  {
    name: 'write_file',
    title: 'Write file',
    description: 'Create or overwrite a file with the given content (parent folders are created). If the file is open, the editor is updated too (the user can undo with Ctrl+Z). The file is saved to disk.',
    inputSchema: S({ path: str('File path relative to the project root.'), content: str('Full new file content.') }, ['path', 'content']),
    annotations: { destructiveHint: true }
  },
  {
    name: 'edit_file',
    title: 'Edit file',
    description: 'Replace exact text in a file. old_text must match exactly once unless replace_all is true. Prefer this over write_file for small changes. The file is saved to disk.',
    inputSchema: S({ path: str('File path relative to the project root.'), old_text: str('Exact text to find (include enough context to be unique).'), new_text: str('Replacement text.'), replace_all: bool('Replace every occurrence.') }, ['path', 'old_text', 'new_text']),
    annotations: { destructiveHint: true }
  },
  {
    name: 'delete_path',
    title: 'Delete file or folder',
    description: 'Delete a file or folder in the project (moved to the Recycle Bin).',
    inputSchema: S({ path: str('Path relative to the project root.') }, ['path']),
    annotations: { destructiveHint: true }
  },
  {
    name: 'rename_path',
    title: 'Rename file or folder',
    description: 'Rename a file or folder in place (same parent folder).',
    inputSchema: S({ path: str('Path relative to the project root.'), new_name: str('New name (no slashes).') }, ['path', 'new_name']),
    annotations: { destructiveHint: true }
  },
  {
    name: 'search',
    title: 'Search in files',
    description: 'Search text across the project (like Ctrl+Shift+F). Returns matching lines with file and line number.',
    inputSchema: S({ query: str('Text or regular expression to find.'), regex: bool('Treat query as a regular expression.'), case_sensitive: bool('Match case.'), include: str('Only search paths containing this text (comma-separated list allowed).'), max_results: num('Maximum matches to return (default 200).') }, ['query']),
    annotations: { readOnlyHint: true }
  },
  {
    name: 'get_diagnostics',
    title: 'Get problems',
    description: 'Get errors and warnings (Luau syntax checks, TypeScript/roblox-ts type errors) for one file or for all open/loaded files.',
    inputSchema: S({ path: str('Optional file path. Omit to get all problems.') }),
    annotations: { readOnlyHint: true }
  },
  {
    name: 'get_type_info',
    title: 'Get type info',
    description: 'Get the inferred Luau type / signature for the identifier at a position in a .lua/.luau file (same as hovering in the editor).',
    inputSchema: S({ path: str('File path.'), line: num('Line (1-based).'), column: num('Column (1-based).') }, ['path', 'line', 'column']),
    annotations: { readOnlyHint: true }
  },
  {
    name: 'get_editor_state',
    title: 'Get editor state',
    description: 'Get what the user is looking at: the active file, cursor position, selected text and open tabs.',
    inputSchema: S(),
    annotations: { readOnlyHint: true }
  },
  {
    name: 'open_in_editor',
    title: 'Open in editor',
    description: 'Open a file in the editor for the user, optionally jumping to a line/column.',
    inputSchema: S({ path: str('File path.'), line: num('Line to reveal (1-based).'), column: num('Column (1-based).') }, ['path'])
  },
  {
    name: 'format_file',
    title: 'Format file',
    description: 'Format a file with the editor formatter (Luau re-indent / TypeScript formatter) and save it.',
    inputSchema: S({ path: str('File path.') }, ['path'])
  },
  {
    name: 'git_status',
    title: 'Git status',
    description: 'Get the git status of the project: branch, upstream, commits ahead/behind, and the staged, unstaged/untracked and conflicted files.',
    inputSchema: S(),
    annotations: { readOnlyHint: true }
  },
  {
    name: 'git_diff',
    title: 'Git diff',
    description: 'Get a unified diff of uncommitted changes (working tree vs index, or staged vs HEAD with staged=true), optionally for one file.',
    inputSchema: S({ path: str('File path (optional; default: all files).'), staged: { type: 'boolean', description: 'Diff staged changes instead of unstaged ones.' } }),
    annotations: { readOnlyHint: true }
  },
  {
    name: 'git_log',
    title: 'Git log',
    description: 'List recent commits (short hash, date, author, subject).',
    inputSchema: S({ max_count: num('How many commits (default 20, max 200).') }),
    annotations: { readOnlyHint: true }
  },
  {
    name: 'git_commit',
    title: 'Git commit',
    description: 'Commit the staged changes with a message. With stage_all=true, stages every change (including new files) first. Does not push.',
    inputSchema: S({ message: str('Commit message.'), stage_all: { type: 'boolean', description: 'Stage all changes before committing.' } }, ['message'])
  },
  {
    name: 'rojo_status',
    title: 'Rojo status',
    description: 'Get Rojo status: installed version, project files, and whether `rojo serve` is running (and on which port).',
    inputSchema: S(),
    annotations: { readOnlyHint: true }
  },
  {
    name: 'rojo_serve',
    title: 'Start Rojo',
    description: 'Start `rojo serve` for the project so Roblox Studio can connect with the Rojo plugin. Also starts the roblox-ts compiler in watch mode for roblox-ts projects.',
    inputSchema: S({ project: str('Project file, e.g. default.project.json (default: auto).'), port: num('Port (default 34872).') })
  },
  {
    name: 'rojo_stop',
    title: 'Stop Rojo',
    description: 'Stop `rojo serve` (and the roblox-ts watcher if running).',
    inputSchema: S()
  },
  {
    name: 'rojo_build',
    title: 'Build place/model file',
    description: 'Run `rojo build` to produce a place or model file (.rbxl, .rbxlx, .rbxm, .rbxmx) in the project folder.',
    inputSchema: S({ output: str('Output file path relative to the project, e.g. build/game.rbxl.'), project: str('Project file (default: auto).') }, ['output'])
  },
  {
    name: 'rojo_get_logs',
    title: 'Rojo logs',
    description: 'Get recent output from Rojo / the roblox-ts compiler (useful to see sync or compile errors).',
    inputSchema: S({ max_lines: num('Lines to return (default 100).') }),
    annotations: { readOnlyHint: true }
  }
];

module.exports = { TOOLS };
