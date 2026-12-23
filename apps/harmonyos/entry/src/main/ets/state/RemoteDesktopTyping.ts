const ENDS_WORD = ['Backspace', 'Enter', 'Escape'];

// A word that the phone's keyboard is still putting together, as in Chinese. It is the keyboard's own: an app sees
// it, if the keyboard tells of it at all, but cannot take a letter off it. The keyboard lets go of all of it when it
// moves to another field, so there are two to type into, and what stays in the one it left does not count.
export class DesktopTyping {
  word = '';
  field = 0;
  private readonly held = ['', ''];

  // Takes what a field holds now, and says what of it is new for the computer.
  read(field: number, text: string, word: string): string {
    const before = this.held[field];
    this.held[field] = text;
    if (field !== this.field) return '';
    this.word = word;
    // A field cannot be emptied of the last word once the next one has begun.
    return text.startsWith(before) ? text.slice(before.length) : text;
  }

  // Ends the word with a key, and says what to type for it. Undefined leaves the key to the computer.
  end(code: string): string | undefined {
    if (this.word.length === 0 || !ENDS_WORD.includes(code)) return undefined;
    // The keyboard marks where a syllable ends.
    const letters = code === 'Enter' ? this.word.split("'").join('') : '';
    this.leave();
    return letters;
  }

  leave(): void {
    this.word = '';
    this.field = 1 - this.field;
  }
}
