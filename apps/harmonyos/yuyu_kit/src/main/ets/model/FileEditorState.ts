// Pure state machine for FileEditorPage save, reload, undo/redo, and lifecycle guards.

import {
  adjustEditorIndent,
  replaceAllEditorMatches,
  replaceEditorMatch,
  utf8ByteLength,
} from './GitFilesModels';
import type {
  EditorFindMatch,
  EditorFindOptions,
  EditorIndentResult,
  FileWritten,
} from './GitFilesModels';

export const FILE_EDITOR_MAX_UNDO: number = 60;

export interface FileEditorSaveSnapshot {
  sentText: string;
  sentBytes: number;
  versionToSend: string | null;
  forceOverwrite: boolean;
}

export interface FileEditorBeginSaveResult {
  started: boolean;
  tooLarge: boolean;
  snapshot: FileEditorSaveSnapshot | null;
}

export interface FileEditorSaveSuccessEffect {
  ignored: boolean;
  savedText: string;
  nextVersion: string;
  nextSize: number;
  dirtyAfter: boolean;
  shouldClose: boolean;
  showSavedToast: boolean;
  notifySaved: boolean;
}

export interface FileEditorSaveFailureEffect {
  ignored: boolean;
  conflict: boolean;
}

export interface FileEditorReloadSnapshot {
  textBeforeReload: string;
  editRevision: number;
}

export interface FileEditorReloadSuccessEffect {
  ignored: boolean;
  applied: boolean;
  conflictReopened: boolean;
  nextText: string;
  nextVersion: string;
  nextSize: number;
  showReloadedToast: boolean;
  notifySaved: boolean;
}

export class FileEditorState {
  text: string;
  savedText: string;
  currentVersion: string;
  undoStack: string[] = [];
  redoStack: string[] = [];
  saving: boolean = false;
  closeAfterSave: boolean = false;
  alive: boolean = true;
  private editRevision: number = 0;

  constructor(initialText: string = '', initialVersion: string = '') {
    this.text = initialText;
    this.savedText = initialText;
    this.currentVersion = initialVersion;
  }

  reset(initialText: string, initialVersion: string): void {
    this.text = initialText;
    this.savedText = initialText;
    this.currentVersion = initialVersion;
    this.undoStack = [];
    this.redoStack = [];
    this.saving = false;
    this.closeAfterSave = false;
    this.alive = true;
    this.editRevision = 0;
  }

  dispose(): void {
    this.alive = false;
  }

  isDirty(): boolean {
    return this.text !== this.savedText;
  }

  applyChange(next: string, recordUndo: boolean): boolean {
    if (next === this.text) return false;
    if (recordUndo) {
      const nextUndo = this.undoStack.concat([this.text]);
      this.undoStack = nextUndo.length > FILE_EDITOR_MAX_UNDO
        ? nextUndo.slice(nextUndo.length - FILE_EDITOR_MAX_UNDO)
        : nextUndo;
      this.redoStack = [];
    }
    this.text = next;
    this.editRevision += 1;
    return true;
  }

  undo(): boolean {
    if (this.undoStack.length === 0) return false;
    const prev = this.undoStack[this.undoStack.length - 1];
    this.undoStack = this.undoStack.slice(0, this.undoStack.length - 1);
    this.redoStack = this.redoStack.concat([this.text]);
    this.text = prev;
    this.editRevision += 1;
    return true;
  }

  redo(): boolean {
    if (this.redoStack.length === 0) return false;
    const next = this.redoStack[this.redoStack.length - 1];
    this.redoStack = this.redoStack.slice(0, this.redoStack.length - 1);
    this.undoStack = this.undoStack.concat([this.text]);
    this.text = next;
    this.editRevision += 1;
    return true;
  }

  indent(selStart: number, selEnd: number, outdent: boolean): EditorIndentResult {
    const res = adjustEditorIndent(this.text, selStart, selEnd, outdent);
    this.applyChange(res.text, true);
    return res;
  }

  replaceMatch(target: EditorFindMatch, replacement: string): boolean {
    const next = replaceEditorMatch(this.text, target, replacement);
    return this.applyChange(next, true);
  }

  replaceAll(query: string, replacement: string, options: EditorFindOptions): boolean {
    if (query.length === 0) return false;
    const next = replaceAllEditorMatches(this.text, query, replacement, options);
    return this.applyChange(next, true);
  }

  cancelConflict(): void {
    this.closeAfterSave = false;
  }

  beginSave(forceOverwrite: boolean, limit: number): FileEditorBeginSaveResult {
    if (this.saving || !this.alive) {
      return { started: false, tooLarge: false, snapshot: null };
    }
    const sentText = this.text;
    const sentBytes = utf8ByteLength(sentText);
    if (sentBytes > limit) {
      this.closeAfterSave = false;
      return { started: false, tooLarge: true, snapshot: null };
    }
    const versionToSend: string | null = forceOverwrite
      ? null
      : (this.currentVersion.length > 0 ? this.currentVersion : null);
    this.saving = true;
    return {
      started: true,
      tooLarge: false,
      snapshot: {
        sentText,
        sentBytes,
        versionToSend,
        forceOverwrite,
      },
    };
  }

  finishSaveSuccess(snapshot: FileEditorSaveSnapshot, written: FileWritten | null): FileEditorSaveSuccessEffect {
    if (!this.alive) {
      return {
        ignored: true,
        savedText: this.savedText,
        nextVersion: this.currentVersion,
        nextSize: 0,
        dirtyAfter: this.isDirty(),
        shouldClose: false,
        showSavedToast: false,
        notifySaved: false,
      };
    }
    this.saving = false;
    const nextVersion = written !== null ? written.version : this.currentVersion;
    const nextSize = written !== null ? written.size : snapshot.sentBytes;
    this.currentVersion = nextVersion;
    // Only the text sent to the host was saved; later edits remain dirty.
    this.savedText = snapshot.sentText;
    const dirtyAfter = this.isDirty();
    const shouldClose = this.closeAfterSave && !dirtyAfter;
    this.closeAfterSave = false;
    if (shouldClose) {
      this.alive = false;
    }
    return {
      ignored: false,
      savedText: snapshot.sentText,
      nextVersion,
      nextSize,
      dirtyAfter,
      shouldClose,
      showSavedToast: true,
      notifySaved: true,
    };
  }

  finishSaveFailure(snapshot: FileEditorSaveSnapshot, isConflict: boolean): FileEditorSaveFailureEffect {
    if (!this.alive) {
      return { ignored: true, conflict: false };
    }
    this.saving = false;
    if (!snapshot.forceOverwrite && isConflict) {
      return { ignored: false, conflict: true };
    }
    this.closeAfterSave = false;
    return { ignored: false, conflict: false };
  }

  beginReload(): FileEditorReloadSnapshot | null {
    if (this.saving || !this.alive) return null;
    this.saving = true;
    this.closeAfterSave = false;
    return {
      textBeforeReload: this.text,
      editRevision: this.editRevision,
    };
  }

  finishReloadSuccess(
    snapshot: FileEditorReloadSnapshot,
    hostText: string,
    hostVersion: string,
    hostSize: number | undefined,
  ): FileEditorReloadSuccessEffect {
    if (!this.alive) {
      return {
        ignored: true,
        applied: false,
        conflictReopened: false,
        nextText: this.text,
        nextVersion: this.currentVersion,
        nextSize: 0,
        showReloadedToast: false,
        notifySaved: false,
      };
    }
    this.saving = false;
    // Keep any edits made while the read was in flight and preserve the prior version
    // so a later normal save cannot overwrite the newer host file without a conflict.
    if (this.text !== snapshot.textBeforeReload || this.editRevision !== snapshot.editRevision) {
      return {
        ignored: false,
        applied: false,
        conflictReopened: true,
        nextText: this.text,
        nextVersion: this.currentVersion,
        nextSize: 0,
        showReloadedToast: false,
        notifySaved: false,
      };
    }
    const nextSize = hostSize !== undefined ? hostSize : utf8ByteLength(hostText);
    this.text = hostText;
    this.savedText = hostText;
    this.currentVersion = hostVersion;
    this.undoStack = [];
    this.redoStack = [];
    return {
      ignored: false,
      applied: true,
      conflictReopened: false,
      nextText: hostText,
      nextVersion: hostVersion,
      nextSize,
      showReloadedToast: true,
      notifySaved: true,
    };
  }

  finishReloadFailure(): boolean {
    if (!this.alive) return false;
    this.saving = false;
    return true;
  }
}
