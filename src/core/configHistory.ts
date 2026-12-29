/**
 * Undo / redo of the Studio. Each entry is a whole configuration, copied when it is recorded.
 *
 * The caller says which state a change starts from. After an import it is the one the main
 * process photographed just before: the page has already received the new configuration
 * (config:updated) when the answer arrives, so what the page holds is no longer the old state.
 */
export const MAX_HISTORY = 30;

export class ConfigHistory<T> {
  private undoStack: T[] = [];
  private redoStack: T[] = [];

  /** A change was made: `previous` is the state it started from. */
  record(previous: T): void {
    this.undoStack = [...this.undoStack.slice(-(MAX_HISTORY - 1)), structuredClone(previous)];
    this.redoStack = [];
  }

  /** The state to go back to, or null. `current` can then be redone. */
  undo(current: T): T | null {
    const target = this.undoStack.pop();
    if (target === undefined) return null;
    this.redoStack.push(structuredClone(current));
    return target;
  }

  redo(current: T): T | null {
    const target = this.redoStack.pop();
    if (target === undefined) return null;
    this.undoStack.push(structuredClone(current));
    return target;
  }

  counts(): { undo: number; redo: number } {
    return { undo: this.undoStack.length, redo: this.redoStack.length };
  }
}
