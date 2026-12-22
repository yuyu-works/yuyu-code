import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as keys from '../main/ets/state/RemoteDesktopKeyboard.ts';
import * as layout from '../main/ets/state/RemoteDesktopLayout.ts';
import * as toolbar from '../main/ets/state/RemoteDesktopToolbarInput.ts';
import * as typing from '../main/ets/state/RemoteDesktopTyping.ts';

const { RemoteDesktopKeyRow } = load('components/RemoteDesktopKeyRow.ets', {
  ...kit, ...keys, ...layout, ...toolbar, ...typing, ...load('yuyu/RemoteDesktopStrings.ets'),
});

const NONE = { offset: -1, value: '' };

// The row over the system's pinyin keyboard, which does here what it did on a HarmonyOS 7.0 emulator. The letters
// are its own. It hands a copy to the field it types into, if the field takes one and `Pinyin preview` is on in its
// settings, and it lets go of them only when it moves to another field. The field it leaves keeps its copy as text,
// and says so a frame later.
function desktop(shares = true) {
  const sent = [];
  const fields = new Map();
  const later = [];
  let at;
  let letters = '';
  let closed = 0;
  const field = (id) => {
    const set = all(row, 'TextInput').find((found) => found.id[0] === id);
    if (!fields.has(id)) fields.set(id, { text: '', word: '' });
    return { set, own: fields.get(id) };
  };
  const changed = (id) => {
    const { set, own } = field(id);
    set.onChange[0](own.text, own.word ? { offset: own.text.length, value: own.word } : NONE);
  };
  const leave = (id) => {
    const { set, own } = field(id);
    set.onEditChange[0](false);
    letters = '';
    later.push(() => {
      if (!own.word) return;
      own.text += own.word;
      own.word = '';
      changed(id);
    });
  };
  const frame = () => later.splice(0).forEach((run) => run());
  const requestFocus = (id) => {
    if (id === at) return;
    if (at !== undefined) leave(at);
    at = id;
    field(id).set.onEditChange[0](true);
  };
  const row = open(RemoteDesktopKeyRow, {
    palette: {}, language: 'en', platform: 'darwin', canControl: true, wide: 390, side: 0, bottom: 0,
    sticky: new kit.RemoteDesktopStickyModifiers(), stickyRevision: 0,
    onInput: (event) => sent.push(event),
    onClose: () => {
      closed++;
      row.aboutToDisappear();
    },
    getUIContext: () => ({ getFocusController: () => ({ requestFocus }) }),
  });
  all(row, 'TextInput').forEach((set) => set.onAppear[0]());
  const key = (label) => controls(row).find((found) => found.label === label);
  return {
    key,
    letters: () => letters,
    shown: () => textOn(row),
    closed: () => closed,
    // What reached the computer since the last look.
    sent: () => sent.splice(0),
    type(word) {
      frame();
      const { set, own } = field(at);
      letters = word;
      if (!shares || set.enablePreviewText?.[0] === false) return;
      own.word = word;
      changed(at);
    },
    // Puts a finished word in the field, which the app empties unless the next word has begun. A mark that ends the
    // word goes in behind it, and the app is asked about the mark before it hears of the word.
    commit(text, mark = '', emptied = true) {
      const { set, own } = field(at);
      const insert = (value) => {
        if (set.onWillInsert[0]({ insertOffset: own.text.length, insertValue: value })) own.text += value;
      };
      letters = '';
      if (own.word) {
        own.text += text;
        own.word = '';
      } else {
        insert(text);
      }
      if (mark) insert(mark);
      changed(at);
      if (!emptied) return;
      own.text = '';
      changed(at);
    },
    // One press of Backspace on an external keyboard, or one repeat of it while it is held.
    erase(heard, type = 'Down') {
      const { set } = field(at);
      for (const by of heard) {
        if (by === 'delete') set.onWillDelete[0]({ deleteOffset: 0, direction: 'TextDeleteDirection.BACKWARD', deleteValue: '' });
        else set.onKeyEvent[0]({ keyCode: 2055, type: `KeyType.${type}` });
      }
    },
    hide() {
      leave(at);
      at = undefined;
      frame();
    },
  };
}

const press = (code) => ({ kind: 'key', code, action: 'press', modifiers: [] });
const text = (value) => ({ kind: 'text', text: value });

test('a word the keyboard has not finished takes Backspace, Enter and Esc for itself', () => {
  for (const [label, code, typed] of [
    ['⌫', 'Backspace', []], ['↵', 'Enter', [text('nihao')]], ['Esc', 'Escape', []],
  ]) {
    const pinyin = desktop();
    pinyin.type("ni'hao");
    const shown = pinyin.shown();
    pinyin.key(label).press();
    assert.deepEqual(pinyin.sent(), typed, label);
    // Nothing else on the phone shows the letters.
    assert.match(shown, /ni'hao/);
    // The keyboard starts over, without closing, and the next word is whole.
    assert.equal(pinyin.letters(), '');
    assert.equal(pinyin.closed(), 0);
    assert.doesNotMatch(pinyin.shown(), /ni/);
    pinyin.type('ma');
    pinyin.commit('吗');
    assert.deepEqual(pinyin.sent(), [text('吗')], label);
    pinyin.key(label).press();
    assert.deepEqual(pinyin.sent(), [press(code)], label);
  }
});

test('the other keys go to the computer while a word is put together', () => {
  const pinyin = desktop();
  pinyin.type('ni');
  for (const [label, code] of [['Tab', 'Tab'], ['←', 'ArrowLeft'], ['Del', 'Delete']]) {
    pinyin.key(label).press();
    assert.deepEqual(pinyin.sent(), [press(code)]);
  }
  assert.equal(pinyin.letters(), 'ni');
});

test('Backspace held on such a word does not go on to delete on the computer', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const pinyin = desktop();
  pinyin.type("ni'hao");
  pinyin.key('⌫').hold();
  t.mock.timers.tick(2000);
  pinyin.key('⌫').letGo();
  assert.deepEqual(pinyin.sent(), []);
  assert.equal(pinyin.letters(), '');
  pinyin.key('⌫').hold();
  t.mock.timers.tick(700);
  pinyin.key('⌫').letGo();
  assert.deepEqual(pinyin.sent(), Array(11).fill(press('Backspace')));
});

test('each word reaches the computer once', () => {
  for (const shares of [true, false]) {
    const pinyin = desktop(shares);
    for (const [word, value] of [["ni'hao", '你好'], ['ma', '吗'], ['ma', '吗']]) {
      pinyin.type(word);
      assert.deepEqual(pinyin.sent(), []);
      pinyin.commit(value);
      assert.deepEqual(pinyin.sent(), [text(value)]);
    }
    // Letters of an English keyboard are never held back.
    pinyin.commit('a');
    assert.deepEqual(pinyin.sent(), [text('a')]);
  }
  const fast = desktop();
  fast.type("ni'hao");
  fast.commit('你好', '', false);
  fast.type('ma');
  fast.commit('吗', '', false);
  fast.type('a');
  fast.key('↵').press();
  assert.deepEqual(fast.sent(), [text('你好'), text('吗'), text('a')]);
});

test('a mark typed on such a word comes after it', () => {
  for (const shares of [true, false]) {
    const pinyin = desktop(shares);
    pinyin.type("ni'hao");
    pinyin.commit('你好', '，');
    assert.equal(pinyin.sent().map((event) => event.text).join(''), '你好，');
  }
});

test('a word left behind when the keyboard closes is not typed', () => {
  const pinyin = desktop();
  pinyin.type("ni'hao");
  pinyin.hide();
  assert.deepEqual(pinyin.sent(), []);
  assert.equal(pinyin.closed(), 1);
});

test('keys go to the computer when the keyboard does not tell about its word', () => {
  const pinyin = desktop(false);
  pinyin.type("ni'hao");
  for (const [label, code] of [['⌫', 'Backspace'], ['↵', 'Enter'], ['Esc', 'Escape']]) {
    pinyin.key(label).press();
    assert.deepEqual(pinyin.sent(), [press(code)]);
  }
});

test('one Backspace on an external keyboard deletes once, however the field hears of it', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const heard of [['delete', 'key'], ['key', 'delete'], ['delete'], ['key']]) {
    const keyboard = desktop();
    for (const times of [1, 1, 12]) {
      // Held, it repeats without going up.
      for (let i = 0; i < times; i++) {
        keyboard.erase(heard);
        t.mock.timers.tick(1);
      }
      keyboard.erase(['key'], 'Up');
      assert.deepEqual(keyboard.sent(), Array(times).fill(press('Backspace')), `${heard} ${times}`);
    }
  }
});

test('repeats that arrive together each delete', () => {
  for (const heard of [['delete', 'key'], ['key', 'delete'], ['delete'], ['key']]) {
    const keyboard = desktop();
    for (let i = 0; i < 3; i++) keyboard.erase(heard);
    assert.deepEqual(keyboard.sent(), Array(3).fill(press('Backspace')), `${heard}`);
  }
});

test('Backspace on the phone does not hide the next one on an external keyboard', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const keyboard = desktop();
  for (const heard of [['delete'], ['key'], ['delete'], ['delete', 'key']]) {
    keyboard.erase(heard);
    if (heard.includes('key')) keyboard.erase(['key'], 'Up');
    t.mock.timers.tick(1);
    assert.deepEqual(keyboard.sent(), [press('Backspace')], `${heard}`);
  }
});

test('Backspace on an external keyboard ends an unfinished word and deletes nothing on the computer', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const heard of [['key', 'delete'], ['key']]) {
    const pinyin = desktop();
    pinyin.type("ni'hao");
    // Held, it repeats, and each deletion comes some milliseconds behind its key.
    for (let i = 0; i < 5; i++) {
      for (const by of heard) {
        pinyin.erase([by]);
        t.mock.timers.tick(5);
      }
    }
    pinyin.erase(['key'], 'Up');
    assert.deepEqual(pinyin.sent(), [], `${heard}`);
    assert.equal(pinyin.letters(), '');
    assert.equal(pinyin.closed(), 0);
    pinyin.erase(heard);
    pinyin.erase(['key'], 'Up');
    assert.deepEqual(pinyin.sent(), [press('Backspace')], `${heard}`);
  }
  const alone = desktop();
  alone.type('ni');
  alone.erase(['delete']);
  assert.deepEqual(alone.sent(), []);
  assert.equal(alone.letters(), '');
});

test('a deletion some milliseconds behind its key does not delete again', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const keyboard = desktop();
  for (let i = 0; i < 3; i++) {
    keyboard.erase(['key']);
    t.mock.timers.tick(5);
    keyboard.erase(['delete']);
    t.mock.timers.tick(5);
  }
  keyboard.erase(['key'], 'Up');
  assert.deepEqual(keyboard.sent(), Array(3).fill(press('Backspace')));
});
