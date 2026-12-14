//! Commands and their key bindings (VS Code-style, matching Umbra's Electron shortcuts).

use gpui_kit::{Action, App, KeyBinding, actions};

actions!(
    umbra,
    [
        OpenFolder,
        OpenFile,
        NewFile,
        Save,
        SaveAll,
        CloseTab,
        CloseFolder,
        NextTab,
        PrevTab,
        QuickOpen,
        CommandPalette,
        PaletteUp,
        PaletteDown,
        PaletteClose,
        ToggleSidebar,
        ShowExplorer,
        ShowRojo,
        ShowSettings,
        ZoomIn,
        ZoomOut,
        ZoomReset,
        ToggleMarkdownPreview,
        RojoServe,
        RojoBuild,
        RojoPlugin,
        RojoSyncBack,
        RojoSourcemap,
        PesdeInstall,
        NewPackage,
        PublishPackage,
        UpdateRobloxApi,
        CheckForUpdates,
        WallyInstall,
        RestartLsp,
        RefreshExplorer,
        NextTheme,
        PickTheme,
        ShowSearch,
        ShowGit,
        ShowPackages,
        ToggleProblems,
        TogglePanel,
        RojoInit,
        GitCommit,
        ToggleComment,
        MoveLineUp,
        MoveLineDown,
        CopyLineDown,
        SelectNextOccurrence,
        SelectAllOccurrences,
        ToggleWordWrap,
        FormatDocument,
        GoToLine,
        GoToSymbol,
        FindReferences,
        RenameSymbol,
        ReopenClosedEditor,
        ShowShortcuts,
        GitClone,
        GitInit,
        GitMergeAbort,
        PickColor,
        OpenThemeEditor,
        HideHints,
        Quit,
        ToggleTerminal,
        NewTerminal,
        KillTerminal,
        TerminalCopy,
        TerminalPaste,
        TerminalSelectAll,
        TerminalClear,
        SplitEditorRight,
        MoveEditorToNewWindow,
        FocusLeftGroup,
        FocusRightGroup,
        OpenPackageExplorer,
    ]
);

/// Opens a folder from the recent list.
#[derive(Clone, PartialEq, Action)]
#[action(namespace = umbra, no_json)]
pub struct OpenRecent {
    pub path: String,
}

const MAC: bool = cfg!(target_os = "macos");

pub fn bind_keys(cx: &mut App) {
    // In the terminal, keys the shell uses (Ctrl+W deletes a word, Ctrl+B / Ctrl+N move,
    // Ctrl+K kills the line…) go to the shell instead of Umbra, with "no action" bindings in the
    // Terminal context. gpui ranks a binding without a context like one in the innermost context
    // and lets the later one win, so single keys are cancelled after Umbra's bindings are added
    // (at the end of this function). A two-key shortcut (Ctrl+K Ctrl+O) is only cancelled by a
    // binding added before it, so those come first.
    let chords_to_shell = ["ctrl-k ctrl-o", "ctrl-k v", "ctrl-k ctrl-t", "ctrl-k ctrl-s", "ctrl-k ctrl-left", "ctrl-k ctrl-right"];
    if !MAC {
        cx.bind_keys(chords_to_shell.map(|k| KeyBinding::new(k, gpui_kit::NoAction, Some("Terminal"))));
    }
    cx.bind_keys([
        KeyBinding::new("ctrl-`", ToggleTerminal, None),
        KeyBinding::new(if MAC { "cmd-\\" } else { "ctrl-\\" }, SplitEditorRight, None),
        KeyBinding::new(if MAC { "cmd-k cmd-left" } else { "ctrl-k ctrl-left" }, FocusLeftGroup, None),
        KeyBinding::new(if MAC { "cmd-k cmd-right" } else { "ctrl-k ctrl-right" }, FocusRightGroup, None),
        KeyBinding::new("ctrl-shift-`", NewTerminal, None),
        KeyBinding::new("ctrl-~", NewTerminal, None),
        KeyBinding::new(if MAC { "cmd-k cmd-o" } else { "ctrl-k ctrl-o" }, OpenFolder, None),
        KeyBinding::new(if MAC { "cmd-o" } else { "ctrl-o" }, OpenFile, None),
        KeyBinding::new(if MAC { "cmd-n" } else { "ctrl-n" }, NewFile, None),
        KeyBinding::new(if MAC { "cmd-s" } else { "ctrl-s" }, Save, None),
        KeyBinding::new(if MAC { "cmd-alt-s" } else { "ctrl-alt-s" }, SaveAll, None),
        KeyBinding::new(if MAC { "cmd-w" } else { "ctrl-w" }, CloseTab, None),
        KeyBinding::new(if MAC { "cmd-f4" } else { "ctrl-f4" }, CloseTab, None),
        KeyBinding::new("ctrl-tab", NextTab, None),
        KeyBinding::new("ctrl-shift-tab", PrevTab, None),
        KeyBinding::new(if MAC { "cmd-pagedown" } else { "ctrl-pagedown" }, NextTab, None),
        KeyBinding::new(if MAC { "cmd-pageup" } else { "ctrl-pageup" }, PrevTab, None),
        KeyBinding::new(if MAC { "cmd-p" } else { "ctrl-p" }, QuickOpen, None),
        KeyBinding::new(if MAC { "cmd-shift-p" } else { "ctrl-shift-p" }, CommandPalette, None),
        KeyBinding::new("f1", CommandPalette, None),
        KeyBinding::new("up", PaletteUp, Some("Palette")),
        KeyBinding::new("down", PaletteDown, Some("Palette")),
        KeyBinding::new("escape", PaletteClose, Some("Palette")),
        KeyBinding::new(if MAC { "cmd-b" } else { "ctrl-b" }, ToggleSidebar, None),
        KeyBinding::new(if MAC { "cmd-shift-e" } else { "ctrl-shift-e" }, ShowExplorer, None),
        KeyBinding::new(if MAC { "cmd-shift-r" } else { "ctrl-shift-r" }, ShowRojo, None),
        KeyBinding::new(if MAC { "cmd-," } else { "ctrl-," }, ShowSettings, None),
        KeyBinding::new(if MAC { "cmd-=" } else { "ctrl-=" }, ZoomIn, None),
        KeyBinding::new(if MAC { "cmd-+" } else { "ctrl-+" }, ZoomIn, None),
        KeyBinding::new(if MAC { "cmd--" } else { "ctrl--" }, ZoomOut, None),
        KeyBinding::new(if MAC { "cmd-0" } else { "ctrl-0" }, ZoomReset, None),
        KeyBinding::new(if MAC { "cmd-shift-v" } else { "ctrl-shift-v" }, ToggleMarkdownPreview, None),
        KeyBinding::new(if MAC { "cmd-k v" } else { "ctrl-k v" }, ToggleMarkdownPreview, None),
        KeyBinding::new(if MAC { "cmd-k cmd-t" } else { "ctrl-k ctrl-t" }, PickTheme, None),
        KeyBinding::new("f12", gpui_kit::component::input::GoToDefinition, Some("Input")),
        KeyBinding::new(if MAC { "cmd-shift-f" } else { "ctrl-shift-f" }, ShowSearch, None),
        KeyBinding::new(if MAC { "cmd-shift-g" } else { "ctrl-shift-g" }, ShowGit, None),
        KeyBinding::new(if MAC { "cmd-shift-x" } else { "ctrl-shift-x" }, ShowPackages, None),
        KeyBinding::new(if MAC { "cmd-shift-m" } else { "ctrl-shift-m" }, ToggleProblems, None),
        KeyBinding::new(if MAC { "cmd-j" } else { "ctrl-j" }, TogglePanel, None),
        KeyBinding::new(if MAC { "cmd-enter" } else { "ctrl-enter" }, GitCommit, Some("CommitMessage")),
        KeyBinding::new(if MAC { "cmd-/" } else { "ctrl-/" }, ToggleComment, Some("Input")),
        KeyBinding::new("alt-up", MoveLineUp, Some("Input")),
        KeyBinding::new("alt-down", MoveLineDown, Some("Input")),
        KeyBinding::new("shift-alt-down", CopyLineDown, Some("Input")),
        KeyBinding::new(if MAC { "cmd-d" } else { "ctrl-d" }, SelectNextOccurrence, Some("Input")),
        KeyBinding::new(if MAC { "cmd-shift-l" } else { "ctrl-shift-l" }, SelectAllOccurrences, Some("Input")),
        KeyBinding::new("alt-z", ToggleWordWrap, None),
        KeyBinding::new("shift-alt-f", FormatDocument, None),
        KeyBinding::new(if MAC { "ctrl-g" } else { "ctrl-g" }, GoToLine, None),
        KeyBinding::new(if MAC { "cmd-shift-o" } else { "ctrl-shift-o" }, GoToSymbol, None),
        KeyBinding::new("shift-f12", FindReferences, Some("Input")),
        KeyBinding::new("f2", RenameSymbol, Some("Input")),
        KeyBinding::new(if MAC { "cmd-shift-t" } else { "ctrl-shift-t" }, ReopenClosedEditor, None),
        KeyBinding::new(if MAC { "cmd-k cmd-s" } else { "ctrl-k ctrl-s" }, ShowShortcuts, None),
        KeyBinding::new(if MAC { "cmd-shift-c" } else { "ctrl-shift-c" }, PickColor, None),
        KeyBinding::new("escape", HideHints, Some("Input")),
        KeyBinding::new("f5", RojoServe, None),
        KeyBinding::new(if MAC { "cmd-q" } else { "ctrl-q" }, Quit, None),
    ]);
    // Terminal bindings, also after the others so they win in the terminal.
    cx.bind_keys([
        KeyBinding::new(if MAC { "cmd-c" } else { "ctrl-shift-c" }, TerminalCopy, Some("Terminal")),
        KeyBinding::new(if MAC { "cmd-v" } else { "ctrl-shift-v" }, TerminalPaste, Some("Terminal")),
        KeyBinding::new(if MAC { "cmd-a" } else { "ctrl-shift-a" }, TerminalSelectAll, Some("Terminal")),
        KeyBinding::new(if MAC { "cmd-k" } else { "ctrl-shift-k" }, TerminalClear, Some("Terminal")),
    ]);
    let keys_to_shell = ["ctrl-n", "ctrl-o", "ctrl-w", "ctrl-b", "ctrl-g", "ctrl-q", "ctrl-k", "alt-z", "shift-alt-f"];
    if !MAC {
        cx.bind_keys(keys_to_shell.map(|k| KeyBinding::new(k, gpui_kit::NoAction, Some("Terminal"))));
    }
}
