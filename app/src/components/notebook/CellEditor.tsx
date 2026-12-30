import { useEffect, useRef } from "react";
import { EditorState, Compartment, Prec, Annotation, type Extension } from "@codemirror/state";
import { EditorView, keymap, drawSelection, highlightActiveLine, placeholder as cmPlaceholder, highlightSpecialChars } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, indentOnInput, syntaxHighlighting, HighlightStyle, indentUnit } from "@codemirror/language";
import { closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap, closeCompletion, completionStatus } from "@codemirror/autocomplete";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { python } from "@codemirror/lang-python";
import { sql, PostgreSQL } from "@codemirror/lang-sql";
import { markdown } from "@codemirror/lang-markdown";
import { tags as t } from "@lezer/highlight";
import type { CellKind } from "../../rpc/types";

// All colours are token variables, so the editor follows the theme with no reconfiguration.
const ekTheme = EditorView.theme({
  "&": { backgroundColor: "transparent", color: "var(--ek-code-variable)", fontSize: "var(--ek-fs-code)" },
  ".cm-content": { fontFamily: "var(--ek-font-mono)", padding: "11px 0", caretColor: "var(--ek-code-cursor)", lineHeight: "var(--ek-lh-code)" },
  ".cm-line": { padding: "0 14px" },
  "&.cm-focused": { outline: "none" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--ek-code-cursor)", borderLeftWidth: "1.5px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--ek-code-selection) !important" },
  ".cm-activeLine": { backgroundColor: "var(--ek-code-active-line)" },
  "&:not(.cm-focused) .cm-activeLine": { backgroundColor: "transparent" },
  ".cm-matchingBracket": { backgroundColor: "var(--ek-accent-soft)", outline: "1px solid var(--ek-border-strong)" },
  ".cm-selectionMatch": { backgroundColor: "var(--ek-surface-3)" },
  ".cm-placeholder": { color: "var(--ek-text-faint)", fontStyle: "normal" },
  ".cm-tooltip": { backgroundColor: "var(--ek-surface)", border: "1px solid var(--ek-border)", borderRadius: "6px", boxShadow: "var(--ek-shadow-pop)", color: "var(--ek-text)" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--ek-accent-soft)", color: "var(--ek-text)" },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--ek-font-mono)", fontSize: "12px" },
  ".cm-panels": { backgroundColor: "var(--ek-surface-2)", color: "var(--ek-text)", borderTop: "1px solid var(--ek-border)" },
  ".cm-searchMatch": { backgroundColor: "var(--ek-stale-soft)", outline: "1px solid var(--ek-stale)" },
  ".cm-scroller": { overflow: "auto" },
});

const ekHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.modifier, t.definitionKeyword, t.moduleKeyword], color: "var(--ek-code-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--ek-code-string)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--ek-code-number)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--ek-code-comment)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: "var(--ek-code-function)" },
  { tag: [t.definition(t.variableName), t.definition(t.function(t.variableName))], color: "var(--ek-code-function)" },
  { tag: [t.className, t.typeName, t.namespace, t.standard(t.variableName)], color: "var(--ek-code-type)" },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], color: "var(--ek-code-operator)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--ek-code-variable)" },
  { tag: t.self, color: "var(--ek-code-keyword)" },
  { tag: t.heading, fontWeight: "700", color: "var(--ek-text)" },
  { tag: t.heading1, fontSize: "1.15em" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "700" },
  { tag: [t.link, t.url], color: "var(--ek-accent-text)", textDecoration: "underline" },
  { tag: t.monospace, color: "var(--ek-code-string)" },
  { tag: t.quote, color: "var(--ek-text-muted)" },
  { tag: t.invalid, color: "var(--ek-error)" },
]);

const External = Annotation.define<boolean>();

function language(kind: CellKind): Extension {
  if (kind === "sql") return sql({ dialect: PostgreSQL, upperCaseKeywords: false });
  if (kind === "markdown") return markdown();
  return python();
}

export interface EditorHandlers {
  onChange(source: string): void;
  onRun(): void; // Ctrl/Cmd+Enter: run in place
  onRunAdvance(): void; // Shift+Enter: run and select next
  onRunInsert(): void; // Alt+Enter: run and insert below
  onEscape(): void;
  onFocus(): void;
  onArrowOut?(dir: -1 | 1): void;
}

export function CellEditor({ source, kind, autoFocus, readOnly = false, handlers, placeholder, ariaLabel }: {
  source: string; kind: CellKind; autoFocus?: boolean; readOnly?: boolean; handlers: EditorHandlers; placeholder?: string; ariaLabel?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const h = useRef(handlers);
  h.current = handlers;
  const lang = useRef(new Compartment());
  const ro = useRef(new Compartment());

  useEffect(() => {
    const keys = Prec.highest(
      keymap.of([
        { key: "Shift-Enter", run: (v) => (closeCompletion(v), h.current.onRunAdvance(), true) },
        { key: "Mod-Enter", run: (v) => (closeCompletion(v), h.current.onRun(), true) },
        { key: "Alt-Enter", run: (v) => (closeCompletion(v), h.current.onRunInsert(), true) },
        {
          key: "Escape",
          // A visible completion popup takes the first Escape (as in JupyterLab); otherwise leave edit mode.
          run: (v) => {
            const visible = completionStatus(v.state) === "active";
            closeCompletion(v);
            if (!visible) h.current.onEscape();
            return true;
          },
        },
        {
          key: "ArrowUp",
          run: (v) => {
            const line = v.state.doc.lineAt(v.state.selection.main.head);
            if (line.number === 1 && v.state.selection.main.empty && h.current.onArrowOut) { h.current.onArrowOut(-1); return true; }
            return false;
          },
        },
        {
          key: "ArrowDown",
          run: (v) => {
            const line = v.state.doc.lineAt(v.state.selection.main.head);
            if (line.number === v.state.doc.lines && v.state.selection.main.empty && h.current.onArrowOut) { h.current.onArrowOut(1); return true; }
            return false;
          },
        },
      ]),
    );
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: source,
        extensions: [
          keys,
          highlightSpecialChars(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          autocompletion({ activateOnTyping: true }),
          highlightActiveLine(),
          highlightSelectionMatches(),
          indentUnit.of("    "),
          EditorState.tabSize.of(4),
          keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
          lang.current.of(language(kind)),
          ro.current.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
          syntaxHighlighting(ekHighlight),
          ekTheme,
          EditorView.lineWrapping,
          cmPlaceholder(placeholder ?? ""),
          EditorView.contentAttributes.of({ "aria-label": ariaLabel ?? "Cell source" }),
          EditorView.domEventHandlers({ blur: (_e, v) => { closeCompletion(v); return false; } }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !u.transactions.some((tr) => tr.annotation(External))) h.current.onChange(u.state.doc.toString());
            if (u.focusChanged && u.view.hasFocus) h.current.onFocus();
          }),
        ],
      }),
    });
    view.current = v;
    if (autoFocus) {
      v.focus();
      v.dispatch({ selection: { anchor: v.state.doc.length } });
    }
    return () => {
      v.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    view.current?.dispatch({ effects: lang.current.reconfigure(language(kind)) });
  }, [kind]);

  useEffect(() => {
    view.current?.dispatch({ effects: ro.current.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]) });
  }, [readOnly]);

  // External changes (agent edits, other clients) replace the document when it differs.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const cur = v.state.doc.toString();
    if (cur !== source) v.dispatch({ changes: { from: 0, to: cur.length, insert: source }, annotations: External.of(true) });
  }, [source]);

  useEffect(() => {
    if (autoFocus && view.current && !view.current.hasFocus) view.current.focus();
  }, [autoFocus]);

  return <div className="cell-editor" ref={host} />;
}
