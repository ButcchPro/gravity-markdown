import { useEffect, useRef, useCallback, useImperativeHandle, type Ref } from 'react';
import { useMarkdownEditor, MarkdownEditorView } from '@gravity-ui/markdown-editor';
import type { MarkdownEditorMode } from '@gravity-ui/markdown-editor';
import { LatexExtension } from '@gravity-ui/markdown-editor-yfm-latex-extension/wysiwyg';
import { Mermaid } from '@gravity-ui/markdown-editor-yfm-mermaid-extension/wysiwyg';
import { applyTablePasteExtensions } from '../editor/tablePaste';
import { sanitizeYfmTables, type YfmConversionResult } from '../utils/yfmTable';
import { canonicalizePipeTables } from '../utils/pipeCanonical';

export interface EditorHandle {
  /**
   * Reads the freshest editor markup and replaces all losslessly
   * convertible YFM tables (#| ... |#) with standard pipe tables,
   * keeping the editor content in sync with the returned value so the
   * dirty flag matches what the caller is about to persist.
   */
  sanitizeForSave: () => YfmConversionResult;
  /** Inserts markdown at the caret (DOCX import → "Insert at cursor"). */
  insertMarkup: (markup: string) => void;
  /** Canonical markup after the editor has finished re-serialising. */
  getSettledValue: () => Promise<string>;
}

interface EditorWrapperProps {
  initialContent: string;
  onSave: (content: string) => void;
  /** Reports the active editing mode for the status bar. */
  onModeChange?: (mode: MarkdownEditorMode) => void;
  ref?: Ref<EditorHandle>;
}

export function EditorWrapper({ initialContent, onSave, onModeChange, ref }: EditorWrapperProps) {
  const editor = useMarkdownEditor({
    md: { html: true },
    initial: { markup: initialContent },
    wysiwygConfig: {
      extensions: (builder) => {
        builder.use(LatexExtension, {
          loadRuntimeScript: () => {
            void import('@diplodoc/latex-extension/runtime');
            void import('@diplodoc/latex-extension/runtime/styles');
          },
        });
        builder.use(Mermaid, { loadRuntimeScript: () => {} });
        applyTablePasteExtensions(builder);
      }
    }
  });

  const debounceRef = useRef<ReturnType<typeof setTimeout>>(null);

  const debouncedSave = useCallback((value: string) => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => onSave(value), 300);
  }, [onSave]);

  useEffect(() => {
    // The debounced stream and the save path must agree on one canonical form,
    // otherwise the file and the editor text differ and the doc reads dirty.
    const handler = () => debouncedSave(canonicalizePipeTables(editor.getValue()));
    editor.on('change', handler);
    return () => {
      editor.off('change', handler);
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [editor, debouncedSave]);

  // Editing mode is part of the document's state: the status bar names it.
  useEffect(() => {
    onModeChange?.(editor.currentMode);
    const handler = (payload: { mode: MarkdownEditorMode }) => onModeChange?.(payload.mode);
    editor.on('change-editor-mode', handler);
    return () => {
      editor.off('change-editor-mode', handler);
    };
  }, [editor, onModeChange]);

  // The imperative handle exists so save flows (Save / Save As / close dialog)
  // always read the freshest markup straight from the editor, not the
  // debounced React state. Side effects (warnings about kept tables) belong
  // to the save flow — this method only reports them in its result.
  const sanitizeForSave = useCallback((): YfmConversionResult => {
    const current = editor.getValue();
    if (!current.includes('#|')) {
      // Same canonical form the change stream uses: writing anything else would
      // make the file differ from the editor's own text and read as dirty.
      return { value: canonicalizePipeTables(current), converted: 0, kept: 0 };
    }
    const sanitized = sanitizeYfmTables(current);
    if (sanitized.converted > 0) {
      editor.replace(sanitized.value);
      // Persist exactly what the editor serialises after the swap.
      return { ...sanitized, value: canonicalizePipeTables(editor.getValue()) };
    }
    return { ...sanitized, value: canonicalizePipeTables(sanitized.value) };
  }, [editor]);

  const insertMarkup = useCallback((markup: string) => {
    editor.insert(markup);
  }, [editor]);

  // The editor serialises lazily: right after `replace()` the value can still
  // be the text we handed over, and the canonical markup appears on the next
  // frame. Saving must persist the canonical form, otherwise the file and the
  // editor disagree and the document reads dirty after a successful save.
  const getSettledValue = useCallback(async (): Promise<string> => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
    return canonicalizePipeTables(editor.getValue());
  }, [editor]);

  useImperativeHandle(
    ref,
    () => ({ sanitizeForSave, insertMarkup, getSettledValue }),
    [sanitizeForSave, insertMarkup, getSettledValue],
  );

  // Keyboard escape from the editing surface: ProseMirror/CodeMirror consume
  // Tab and keep the focus trapped, so Esc returns to the app toolbar — the
  // documented way out for keyboard-only users (WCAG 2.1.2).
  const handleEditorKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    const target = event.target as HTMLElement | null;
    if (!target?.closest('.ProseMirror, .cm-editor')) return;
    event.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    document.querySelector<HTMLElement>('.toolbar button')?.focus();
  }, []);

  return (
    <div className="editor-wrapper" onKeyDownCapture={handleEditorKeyDown}>
      <MarkdownEditorView editor={editor} stickyToolbar autofocus />
    </div>
  );
}
