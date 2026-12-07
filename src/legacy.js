/* ===== lesson parser ===== */
/*@parser*/
function parseLessons(src) {
  const lessons = [];
  let L = null, block = null, sub = 'main';
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\r$/, '');
    let m;
    if ((m = line.match(/^=== (.*)$/))) {
      const [id, stage, title, summary] = m[1].split(' | ').map(s => s.trim());
      L = { id, stage: +stage, title, summary, blocks: [] };
      lessons.push(L); block = null; continue;
    }
    if (!L) continue;
    if ((m = line.match(/^--- (\w+)(?: (.*))?$/))) {
      const args = (m[2] || '').split(/\s+/).filter(Boolean);
      block = { type: m[1], lang: args[0] || 'js', flags: args.slice(1), lines: [], parts: {} };
      sub = 'main'; L.blocks.push(block); continue;
    }
    if (!block) continue;
    if ((m = line.match(/^>>> (\w+)$/))) { sub = m[1]; block.parts[sub] = []; continue; }
    (sub === 'main' ? block.lines : block.parts[sub]).push(line);
  }
  const trim = arr => { const a = arr.slice(); while (a.length && !a[0].trim()) a.shift(); while (a.length && !a[a.length - 1].trim()) a.pop(); return a; };
  for (const l of lessons) for (const b of l.blocks) {
    b.lines = trim(b.lines);
    for (const k in b.parts) b.parts[k] = trim(b.parts[k]);
    if (b.type === 'challenge') {
      b.prompt = b.lines.join('\n');
      b.starter = (b.parts.starter || []).join('\n') + '\n';
      b.expect = (b.parts.expect || []).join('\n');
      b.require = (b.parts.require || []).map(r => { const i = r.lastIndexOf(' :: '); return { re: r.slice(0, i), msg: r.slice(i + 4) }; });
      b.hint = (b.parts.hint || []).join('\n');
      b.answer = (b.parts.answer || []).join('\n') + '\n';
      b.recap = (b.parts.recap || []).join(' ').split(/\s+/).filter(Boolean);
    }
    if (b.type === 'quiz') {
      b.qs = [];
      for (const ln of b.lines) {
        if (ln.startsWith('Q: ')) b.qs.push({ q: ln.slice(3), opts: [], answer: -1, why: '' });
        else if (ln.startsWith('- ') || ln.startsWith('* ')) { const q = b.qs[b.qs.length - 1]; if (ln[0] === '*') q.answer = q.opts.length; q.opts.push(ln.slice(2)); }
        else if (ln.startsWith('? ')) b.qs[b.qs.length - 1].why = ln.slice(2);
      }
    }
  }
  return lessons;
}
/*@endparser*/

/* ===== sandboxed runner (Web Worker) ===== */
/*@worker*/
function workerMain() {
  const _st = self.setTimeout.bind(self), _ct = self.clearTimeout.bind(self), _si = self.setInterval.bind(self), _ci = self.clearInterval.bind(self);
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'indexedDB', 'caches']) {
    try { Object.defineProperty(self, name, { value: undefined, writable: false, configurable: false }); } catch (e) {}
  }
  const timers = new Set();
  let mainDone = false, sentDone = false;
  const IDENT = /^[A-Za-z_$][\w$]*$/;
  function fmt(v, depth, top, seen) {
    if (typeof v === 'string') return top ? v : "'" + v.replace(/'/g, "\\'") + "'";
    if (v === null) return 'null';
    if (v === undefined) return 'undefined';
    if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
    if (typeof v === 'bigint') return v + 'n';
    if (typeof v === 'boolean' || typeof v === 'symbol') return String(v);
    if (typeof v === 'function') { const s = Function.prototype.toString.call(v); return s.startsWith('class') ? '[class ' + (v.name || '(anonymous)') + ']' : '[Function: ' + (v.name || '(anonymous)') + ']'; }
    if (v instanceof Error) return v.name + ': ' + v.message;
    if (seen.has(v)) return '[Circular]';
    if (depth > 3) return Array.isArray(v) ? '[Array]' : '[Object]';
    seen.add(v);
    let out;
    const sub = x => fmt(x, depth + 1, false, seen);
    if (Array.isArray(v)) out = v.length ? '[ ' + v.map(sub).join(', ') + ' ]' : '[]';
    else if (v instanceof Map) out = 'Map(' + v.size + ') {' + (v.size ? ' ' + [...v].map(([k, x]) => sub(k) + ' => ' + sub(x)).join(', ') + ' ' : '') + '}';
    else if (v instanceof Set) out = 'Set(' + v.size + ') {' + (v.size ? ' ' + [...v].map(sub).join(', ') + ' ' : '') + '}';
    else if (v instanceof Promise) out = 'Promise { <pending> }';
    else if (v instanceof Date) out = v.toISOString();
    else {
      const keys = Object.keys(v);
      const proto = Object.getPrototypeOf(v);
      const name = proto && proto !== Object.prototype && proto.constructor && proto.constructor.name ? proto.constructor.name + ' ' : (proto === null ? '[Object: null prototype] ' : '');
      out = keys.length ? name + '{ ' + keys.map(k => (IDENT.test(k) ? k : "'" + k + "'") + ': ' + sub(v[k])).join(', ') + ' }' : name + '{}';
    }
    seen.delete(v);
    return out;
  }
  const send = (type, args) => postMessage({ type, text: args.map(a => fmt(a, 0, true, new Set())).join(' ') });
  const report = (e) => postMessage({ type: 'uncaught', text: (e && typeof e === 'object' && 'message' in e) ? (e.name || 'Error') + ': ' + e.message : 'Uncaught ' + fmt(e, 0, false, new Set()) });
  const con = {
    log: (...a) => send('log', a), info: (...a) => send('log', a), debug: (...a) => send('log', a),
    warn: (...a) => send('warn', a), error: (...a) => send('error', a), table: (...a) => send('log', a),
  };
  const check = () => _st(() => { if (mainDone && !sentDone && timers.size === 0) { sentDone = true; postMessage({ type: 'done' }); } }, 0);
  const st = (fn, ms, ...args) => { const id = _st(() => { timers.delete(id); try { if (typeof fn === 'function') fn(...args); } catch (e) { report(e); } check(); }, ms); timers.add(id); return id; };
  const ct = (id) => { if (timers.has(id)) { timers.delete(id); _ct(id); check(); } };
  const si = (fn, ms, ...args) => { const id = _si(() => { try { fn(...args); } catch (e) { report(e); } }, ms); timers.add(id); return id; };
  const ci = (id) => { if (timers.has(id)) { timers.delete(id); _ci(id); check(); } };
  self.addEventListener('unhandledrejection', (e) => { e.preventDefault(); report(e.reason); });
  self.onmessage = async (e) => {
    const AF = Object.getPrototypeOf(async function () {}).constructor;
    let fn;
    try { fn = new AF('console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', e.data.code); }
    catch (err) { report(err); mainDone = true; check(); return; }
    try { await fn(con, st, ct, si, ci); } catch (err) { report(err); }
    mainDone = true; check();
  };
}
/*@endworker*/

let workerURL = null;
function runJS(code, onLine) {
  if (!workerURL) workerURL = URL.createObjectURL(new Blob(['(' + workerMain.toString() + ')()'], { type: 'text/javascript' }));
  return new Promise((resolve) => {
    const w = new Worker(workerURL);
    const lines = [];
    let finished = false;
    const finish = () => { finished = true; clearTimeout(t); w.terminate(); resolve(lines); };
    const push = (l) => { lines.push(l); onLine && onLine(l); };
    const t = setTimeout(() => { if (!finished) { push({ type: 'uncaught', text: '5秒以内に終わらなかったので止めました（無限ループになっていませんか？）' }); finish(); } }, 5000);
    w.onmessage = (e) => { if (finished) return; if (e.data.type === 'done') return finish(); push(e.data); };
    w.onerror = (e) => { e.preventDefault(); if (!finished) { push({ type: 'uncaught', text: e.message || 'エラー' }); finish(); } };
    w.postMessage({ code });
  });
}

/* ===== TypeScript ===== */
let tsPromise = null;
let tsAPI = null;
function loadTS() {
  if (!tsPromise) {
    tsPromise = import('typescript')
      .then((module) => { tsAPI = module.default || module; return tsAPI; })
      .catch((error) => { tsPromise = null; throw error; });
  }
  return tsPromise;
}
const LIB_DTS = document.getElementById('lib-dts').textContent;
let libSF = null;
function tsCheck(code) {
  const ts = tsAPI;
  const opts = { noLib: true, target: ts.ScriptTarget.ES5, strict: true, noEmit: true, types: [] };
  if (!libSF) libSF = ts.createSourceFile('/lib.d.ts', LIB_DTS, ts.ScriptTarget.ES5, true);
  const main = ts.createSourceFile('/main.ts', code, ts.ScriptTarget.ES5, true);
  const host = {
    getSourceFile: (f) => (f === '/main.ts' ? main : f === '/lib.d.ts' ? libSF : undefined),
    writeFile() {}, getDefaultLibFileName: () => '/lib.d.ts', useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: (f) => f, getCurrentDirectory: () => '/', getNewLine: () => '\n',
    fileExists: (f) => f === '/main.ts' || f === '/lib.d.ts', readFile: () => undefined,
    directoryExists: () => true, getDirectories: () => [],
  };
  const program = ts.createProgram(['/lib.d.ts', '/main.ts'], opts, host);
  const syn = program.getSyntacticDiagnostics(main);
  const diags = syn.length ? syn : program.getSemanticDiagnostics(main);
  return diags.map((d) => {
    const pos = d.file && d.start != null ? d.file.getLineAndCharacterOfPosition(d.start) : null;
    return { code: d.code, line: pos ? pos.line + 1 : null, text: ts.flattenDiagnosticMessageText(d.messageText, '\n'), syntax: syn.length > 0 };
  });
}
function tsTranspile(code) {
  const ts = tsAPI;
  return ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
}
const TS_GLOSS = {
  2322: '型が合いません。入れようとした値の型が、宣言された型と違います。',
  2345: '引数の型が合いません。',
  2554: '引数の数が合いません。',
  2555: '引数が足りません。',
  7006: '引数に型が付いていません（暗黙の any）。「: 型」を付けましょう。',
  7005: '変数の型が決まりません（暗黙の any）。',
  7031: '分割代入した値に型が付いていません（暗黙の any）。',
  7034: '変数の型が決まりません（暗黙の any）。',
  2339: 'その型には、このプロパティがありません。',
  2551: 'そのプロパティはありません（つづりミス？）。',
  2304: 'その名前が見つかりません（宣言していない／つづりミス？）。',
  2552: 'その名前が見つかりません（つづりミス？）。',
  18048: 'undefined かもしれない値です。チェックしてから使いましょう。',
  18047: 'null かもしれない値です。チェックしてから使いましょう。',
  18049: 'null か undefined かもしれない値です。',
  2532: 'undefined かもしれない値です。',
  2531: 'null かもしれない値です。',
  2540: 'readonly（読み取り専用）なので書き換えられません。',
  2588: 'const の変数には再代入できません。',
  2353: '型に存在しないプロパティを書いています。',
  2741: '必須のプロパティが足りません。',
  2739: '必須のプロパティが足りません。',
  2367: 'この比較は常に false になります（型が重なりません）。',
  2366: '戻り値を返さない経路があります。',
  2355: '戻り値の型を宣言したのに、値を返していません。',
  2769: 'この呼び出し方に合う形がありません。',
  18046: 'unknown 型なので、型を絞り込んでから使いましょう。',
  2349: 'この値は関数として呼び出せません。',
  2448: '宣言より前で使っています。',
  2451: '同じ名前の変数を二重に宣言しています。',
  2393: '同じ名前の関数を二重に定義しています。',
  1005: '書き方に誤りがあります（記号の不足）。',
  1128: '書き方に誤りがあります。',
  1109: '式が必要です。',
};
function runtimeGloss(t) {
  if (/is not defined/.test(t)) return '宣言されていない名前です（つづりミス？）';
  if (/Cannot read propert/.test(t)) return 'undefined か null のプロパティを読もうとしました';
  if (/Assignment to constant/.test(t)) return 'const の変数に再代入しようとしました';
  if (/is not a function/.test(t)) return '関数ではないものを呼び出そうとしました';
  if (/^SyntaxError/.test(t)) return '書き方に誤りがあります（カッコや引用符の閉じ忘れなど）';
  if (/before initialization/.test(t)) return '宣言より前で使っています';
  return '';
}

/* ===== editor ===== */
const KW = new Set('const let var function return if else for while do of in new class extends super this switch case default break continue try catch finally throw async await typeof instanceof import export from as true false null undefined void delete yield get set static'.split(' '));
const TSKW = new Set('interface type implements keyof readonly enum declare namespace abstract private public protected is infer satisfies'.split(' '));
const TSTYPES = new Set('number string boolean any unknown never object bigint symbol'.split(' '));
const escH = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function highlightLines(code, lang) {
  const re = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\[\s\S]|[^`\\])*`?)|(\b\d[\d_]*(?:\.\d+)?\b)|(#?[A-Za-z_$][\w$]*)/g;
  const lines = [''];
  const add = (text, cls) => text.split('\n').forEach((p, i) => {
    if (i > 0) lines.push('');
    if (p) lines[lines.length - 1] += cls ? '<span class="tk-' + cls + '">' + escH(p) + '</span>' : escH(p);
  });
  let last = 0, m;
  while ((m = re.exec(code))) {
    add(code.slice(last, m.index));
    const t = m[0];
    let cls = '';
    if (m[1]) cls = 'com';
    else if (m[2]) cls = 'str';
    else if (m[3]) cls = 'num';
    else if (m[4]) {
      if (KW.has(t)) cls = 'kw';
      else if (lang === 'ts' && TSKW.has(t)) cls = 'kw';
      else if (lang === 'ts' && TSTYPES.has(t)) cls = 'type';
      else if (/^[A-Z]/.test(t)) cls = 'type';
      else if (code[re.lastIndex] === '(') cls = 'fn';
    }
    add(t, cls);
    last = re.lastIndex;
  }
  add(code.slice(last));
  return lines;
}
let edSeq = 0;
// [label, text to insert, how far to move the cursor back afterwards] / nav keys move the cursor
const KEYS = [
  ['インデント', '  ', 0, 'wide'], ['←', 'left', 0, 'nav'], ['→', 'right', 0, 'nav'],
  ['( )', '()', 1], ['{ }', '{}', 1], ['[ ]', '[]', 1], ['" "', '""', 1], ['` `', '``', 1], ['${ }', '${}', 1],
  [';', ';'], [':', ':'], ['.', '.'], ['=', '='], ['=>', ' => '], ['===', ' === '],
  ['<', '<'], ['>', '>'], ['!', '!'], ['?', '?'], ['&&', ' && '], ['||', ' || '], ['+', '+'], ['-', '-'],
];
function makeEditor(code, lang, onChange, opts = {}) {
  const box = document.createElement('div');
  const stack = document.createElement('div'); stack.className = 'ed-stack';
  const pre = document.createElement('pre'); pre.className = 'ed-hl';
  box.append(stack);
  const api = { el: box, get value() { return opts.readonly ? code : ta.value; } };
  stack.append(pre);
  let ta = null;
  const paint = (v) => {
    pre.innerHTML = highlightLines(v, lang).map((l, i) => '<div class="l" data-n="' + (i + 1) + '">' + (l || '&#8203;') + '</div>').join('');
  };
  if (opts.readonly) { box.classList.add('static'); paint(code); return api; }
  pre.setAttribute('aria-hidden', 'true');
  ta = document.createElement('textarea');
  ta.className = 'ed-input'; ta.id = 'ed-' + (opts.key || ++edSeq);
  ta.setAttribute('aria-label', 'コードエディタ');
  ta.spellcheck = false; ta.wrap = 'soft'; ta.rows = 1; ta.cols = 1;
  ta.setAttribute('autocapitalize', 'off'); ta.setAttribute('autocomplete', 'off'); ta.setAttribute('autocorrect', 'off');
  ta.value = code;
  stack.append(ta);
  const changed = () => { paint(ta.value); onChange && onChange(ta.value); };
  const insert = (text) => {
    const s = ta.selectionStart, e = ta.selectionEnd;
    ta.setRangeText(text, s, e, 'end'); changed();
  };
  ta.addEventListener('input', changed);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') { e.preventDefault(); insert('  '); }
    else if (e.key === 'Enter' && !e.isComposing) {
      const s = ta.selectionStart; const before = ta.value.slice(0, s);
      const lineStart = before.lastIndexOf('\n') + 1; const line = before.slice(lineStart);
      let ind = (line.match(/^\s*/) || [''])[0];
      if (/[{([]\s*$/.test(line)) ind += '  ';
      e.preventDefault(); insert('\n' + ind);
    }
  });
  paint(code);
  const kb = document.createElement('div'); kb.className = 'keybar';
  for (const [label, text, back = 0, kind] of KEYS) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'key' + (kind ? ' ' + kind : ''); b.textContent = label;
    if (kind === 'nav') b.setAttribute('aria-label', label === '←' ? 'カーソルを左へ' : 'カーソルを右へ');
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      ta.focus();
      if (kind === 'nav') {
        const p = text === 'left' ? Math.max(0, ta.selectionStart - 1) : Math.min(ta.value.length, ta.selectionEnd + 1);
        ta.setSelectionRange(p, p); return;
      }
      insert(text);
      if (back) { const p = ta.selectionStart - back; ta.setSelectionRange(p, p); }
    });
    kb.append(b);
  }
  api.keybar = kb;
  api.set = (v) => { ta.value = v; changed(); };
  return api;
}

/* ===== markdown-lite ===== */
function inl(s) {
  let out = '', last = 0, m;
  const re = /``\s?(.+?)\s?``|`([^`]+)`|\*\*([^*]+)\*\*/g;
  while ((m = re.exec(s))) {
    out += escH(s.slice(last, m.index));
    if (m[1] != null || m[2] != null) out += '<code>' + escH(m[1] != null ? m[1] : m[2]) + '</code>';
    else out += '<strong>' + inl(m[3]) + '</strong>';
    last = re.lastIndex;
  }
  return out + escH(s.slice(last));
}
function md(src) {
  const lines = src.split('\n'); let i = 0, html = '';
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    if (/^- /.test(l)) { const it = []; while (i < lines.length && /^- /.test(lines[i])) it.push(lines[i++].slice(2)); html += '<ul>' + it.map((x) => '<li>' + inl(x) + '</li>').join('') + '</ul>'; continue; }
    if (/^\d+\. /.test(l)) { const it = []; while (i < lines.length && /^\d+\. /.test(lines[i])) it.push(lines[i++].replace(/^\d+\. /, '')); html += '<ol>' + it.map((x) => '<li>' + inl(x) + '</li>').join('') + '</ol>'; continue; }
    if (/^> /.test(l)) { const t = []; while (i < lines.length && /^> /.test(lines[i])) t.push(lines[i++].slice(2)); html += '<p class="tip">' + inl(t.join('')) + '</p>'; continue; }
    const p = []; while (i < lines.length && lines[i].trim() && !/^(- |\d+\. |> )/.test(lines[i])) p.push(lines[i++]);
    html += '<p>' + inl(p.join('')) + '</p>';
  }
  return html;
}

/* ===== data & state ===== */
const LESSONS = parseLessons(document.getElementById('lessons-src').textContent);
const BY_ID = Object.fromEntries(LESSONS.map((l, i) => [l.id, Object.assign(l, { index: i })]));
const STAGES = [
  { n: 1, name: 'JS 基礎', lang: 'js', blurb: '変数・条件・ループ・関数・配列・オブジェクト' },
  { n: 2, name: 'JS 実践', lang: 'js', blurb: '配列メソッド・分割代入・クラス・非同期' },
  { n: 3, name: 'TypeScript', lang: 'ts', blurb: '型注釈から、ジェネリクス・ユーティリティ型まで' },
];
const stageOf = (l) => STAGES[l.stage - 1];
const KEY = 'jsts-dojo-v1';
const DEFAULT_STATE = () => ({ done: {}, passed: {}, solved: {}, quiz: {}, drafts: {}, last: null, playLang: 'js', play: {} });
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const lessonIds = new Set(LESSONS.map((lesson) => lesson.id));
function pickLessonRecord(value, valid) {
  const result = Object.create(null);
  if (isRecord(value)) {
    for (const [id, item] of Object.entries(value)) {
      if (lessonIds.has(id) && valid(item)) result[id] = item;
    }
  }
  return result;
}
function restoreState() {
  const restored = DEFAULT_STATE();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw || raw.length > 1_000_000) return restored;
    const saved = JSON.parse(raw);
    if (!isRecord(saved)) return restored;
    restored.done = pickLessonRecord(saved.done, (value) => value === true);
    restored.passed = pickLessonRecord(saved.passed, (value) => value === true);
    restored.solved = pickLessonRecord(saved.solved, (value) => typeof value === 'string' && value.length <= 100_000);
    restored.drafts = Object.create(null);
    if (isRecord(saved.drafts)) {
      for (const [key, value] of Object.entries(saved.drafts)) {
        const id = key.endsWith('-ch') ? key.slice(0, -3) : '';
        if (lessonIds.has(id) && typeof value === 'string' && value.length <= 100_000) restored.drafts[key] = value;
      }
    }
    restored.play = Object.create(null);
    if (isRecord(saved.play)) {
      for (const lang of ['js', 'ts']) {
        if (typeof saved.play[lang] === 'string' && saved.play[lang].length <= 100_000) restored.play[lang] = saved.play[lang];
      }
    }
    restored.quiz = Object.create(null);
    if (isRecord(saved.quiz)) {
      for (const [id, questions] of Object.entries(saved.quiz)) {
        if (!lessonIds.has(id) || !isRecord(questions)) continue;
        const safeQuestions = Object.create(null);
        for (const [index, answer] of Object.entries(questions)) {
          if (!/^\d{1,3}$/.test(index) || !isRecord(answer)) continue;
          safeQuestions[index] = {
            wrong: Array.isArray(answer.wrong) ? answer.wrong.filter((item) => Number.isInteger(item) && item >= 0 && item < 100).slice(0, 100) : [],
            ok: answer.ok === true,
          };
        }
        restored.quiz[id] = safeQuestions;
      }
    }
    restored.last = lessonIds.has(saved.last) ? saved.last : null;
    restored.playLang = saved.playLang === 'ts' ? 'ts' : 'js';
  } catch (error) {
    console.warn('保存済みの学習データを読み込めませんでした。', error);
  }
  return restored;
}
let state = restoreState();
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch (error) { console.error('学習データを保存できませんでした。', error); }
  }, 200);
}

const $app = document.getElementById('app');
const $top = document.getElementById('topbar');
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v; else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (v != null && v !== false) el.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
};
const ICON = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l13-7.5z"/></svg>',
  reset: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/></svg>',
  back: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
};
const doneCount = () => LESSONS.filter((l) => state.done[l.id]).length;
const nextLesson = () => LESSONS.find((l) => !state.done[l.id]) || null;

/* ===== execution UI ===== */
async function execute(code, lang, out) {
  out.hidden = false; out.innerHTML = '';
  const label = h('div', { class: 'out-label' }, h('span', { class: 'spinner' }), h('span', {}, lang === 'ts' ? '型チェック中' : '実行中'));
  out.append(label);
  const setLabel = (t, spin) => { label.innerHTML = ''; if (spin) label.append(h('span', { class: 'spinner' })); label.append(h('span', {}, t)); };
  let runCode = code;
  if (lang === 'ts') {
    if (!tsAPI) setLabel('TypeScript を読み込み中（初回のみ）', true);
    try { await loadTS(); } catch (e) {
      setLabel('エラー', false);
      out.append(h('div', { class: 'ln uncaught' }, 'TypeScript コンパイラを読み込めませんでした。通信状況を確認して、もう一度実行してください。'));
      return { ok: false, lines: [], loadError: true };
    }
    setLabel('型チェック中', true);
    await new Promise((r) => setTimeout(r, 16));
    let diags;
    try { diags = tsCheck(code); } catch (e) { diags = [{ code: 0, line: null, text: String(e && e.message || e) }]; }
    if (diags.length) {
      setLabel(diags[0].syntax ? '構文エラー ' + diags.length + '件' : '型エラー ' + diags.length + '件 — 直すと実行できます', false);
      for (const d of diags.slice(0, 8)) {
        out.append(h('div', { class: 'diag' }, d.line ? h('b', {}, d.line + '行目') : null, TS_GLOSS[d.code] || '', h('span', { class: 'en' }, 'TS' + d.code + ': ' + d.text)));
      }
      return { ok: false, lines: [], diags };
    }
    runCode = tsTranspile(code);
  }
  setLabel('実行中', true);
  const lines = await runJS(runCode, (l) => {
    const gl = l.type === 'uncaught' ? runtimeGloss(l.text) : '';
    out.append(h('div', { class: 'ln ' + l.type }, l.type === 'uncaught' ? 'エラー: ' + l.text : l.text, gl ? h('span', { class: 'jp' }, gl) : null));
  });
  setLabel(lang === 'ts' ? '型チェック OK · 出力' : '出力', false);
  if (!lines.length) out.append(h('div', { class: 'ln sys' }, '（表示なし。console.log で値を表示できます）'));
  return { ok: true, lines };
}

function codeCell({ code, lang, title, key, onChange, readonly, extraButtons, onReset, resetLabel = '戻す' }) {
  const out = h('div', { class: 'out', hidden: true, 'aria-live': 'polite' });
  const ed = makeEditor(code, lang, onChange, { key, readonly });
  const runBtn = h('button', { class: 'cbtn run ' + lang, type: 'button', html: ICON.play + '実行' });
  const resetBtn = h('button', { class: 'cbtn', type: 'button', html: ICON.reset + resetLabel });
  const bar = h('div', { class: 'cbar' }, h('span', { class: 'lang ' + lang }, lang.toUpperCase()), h('span', { class: 'ttl' }, title), extraButtons || null, readonly ? null : resetBtn, readonly ? null : runBtn);
  const cell = h('div', { class: 'cell-code' }, bar, ed.el, ed.keybar || null, out);
  runBtn.addEventListener('click', async () => { runBtn.disabled = true; try { await execute(ed.value, lang, out); } finally { runBtn.disabled = false; } });
  resetBtn.addEventListener('click', () => { if (onReset) onReset(ed); else ed.set(code); out.hidden = true; });
  return { cell, ed, out, runBtn, resetBtn };
}

/* ===== views ===== */
let currentView = 'home';
function setTab(which) {
  document.getElementById('tab-course').setAttribute('aria-current', which === 'course' ? 'page' : 'false');
  document.getElementById('tab-play').setAttribute('aria-current', which === 'play' ? 'page' : 'false');
}
function topbarHome() {
  $top.innerHTML = '';
  $top.append(h('span', { class: 'mark', 'aria-hidden': 'true' }, h('span', { class: 'j' }, 'JS'), h('span', { class: 't' }, 'TS')), h('h2', {}, 'JS→TS 道場'), h('span', { class: 'top-count' }, doneCount() + '/' + LESSONS.length));
}

function renderHome() {
  currentView = 'home'; setTab('course'); topbarHome();
  $app.innerHTML = '';
  const nxt = nextLesson();
  const dc = doneCount();
  const cells = h('div', { class: 'cells', 'aria-hidden': 'true' }, LESSONS.map((l) => h('div', { class: 'cell ' + stageOf(l).lang + (state.done[l.id] ? ' on' : '') + (nxt && nxt.id === l.id ? ' now' : '') })));
  const tsStart = LESSONS.findIndex((l) => l.stage === 3);
  const hero = h('section', { class: 'hero' },
    h('h1', {}, 'JavaScript', h('span', { class: 'arrow' }, ' → '), 'TypeScript'),
    h('p', {}, 'スマホで書いて、実行して、身につける。JSの基礎から始めて、TypeScriptを使いこなせるところまで進む23レッスンです。'),
    h('div', { class: 'route' },
      h('div', { class: 'route-head' }, h('b', {}, String(dc), h('small', {}, '/ ' + LESSONS.length + ' 完了')), h('span', {}, dc >= tsStart ? 'TypeScript ステージ' + (dc === LESSONS.length ? ' 修了' : 'に到達') : 'TypeScript まであと ' + (tsStart - dc) + ' レッスン')),
      cells,
      h('div', { class: 'route-ends' }, h('span', { class: 'a' }, 'JavaScript'), h('span', { class: 'b' }, 'TypeScript'))
    ),
    nxt ? h('button', { class: 'btn btn-main continue', type: 'button', onclick: () => openLesson(nxt.id) }, dc ? '続きから' : 'はじめる', h('span', {}, String(nxt.index + 1).padStart(2, '0') + ' ' + nxt.title)) : h('p', {}, 'すべてのレッスンを完了しました。練習場で自由に書いてみましょう。')
  );
  $app.append(hero);
  for (const st of STAGES) {
    const ls = LESSONS.filter((l) => l.stage === st.n);
    const d = ls.filter((l) => state.done[l.id]).length;
    const sec = h('section', { class: 'stage' },
      h('div', { class: 'stage-head' }, h('span', { class: 'chip ' + st.lang }, 'Stage ' + st.n), h('h3', {}, st.name), h('span', { class: 'cnt' }, d + '/' + ls.length)),
      h('ul', { class: 'lessons' }, ls.map((l) => {
        const done = state.done[l.id], part = !done && state.passed[l.id];
        return h('li', {}, h('button', { class: 'lrow', type: 'button', onclick: () => openLesson(l.id) },
          h('span', { class: 'lnum' }, String(l.index + 1).padStart(2, '0')),
          h('span', { class: 'ltxt' }, h('b', {}, l.title), h('span', {}, l.summary)),
          h('span', { class: 'lstat ' + st.lang + (done ? ' done' : part ? ' part' : ''), 'aria-label': done ? '完了' : '未完了', html: done ? ICON.check : '' })
        ));
      }))
    );
    $app.append(sec);
  }
  $app.append(h('p', { class: 'note' }, '進み具合と書いたコードは、この端末のブラウザに保存されます。'));
}

function openLesson(id) {
  const L = BY_ID[id]; if (!L) return renderHome();
  currentView = 'lesson'; setTab('course');
  state.last = id; save();
  const st = stageOf(L);
  if (st.lang === 'ts') loadTS().catch(() => {});
  $top.innerHTML = '';
  $top.append(h('button', { class: 'back', type: 'button', onclick: renderHome, html: ICON.back + 'コース' }), h('h2', {}, L.title), h('span', { class: 'top-count' }, (L.index + 1) + '/' + LESSONS.length));
  $app.innerHTML = '';
  const wrap = h('article', { class: 'lesson ' + st.lang });
  wrap.append(h('header', { class: 'lhead' },
    h('div', { class: 'lmeta' }, h('span', { class: 'chip ' + st.lang }, 'Stage ' + st.n + ' · ' + st.name), h('span', {}, 'Lesson ' + String(L.index + 1).padStart(2, '0'))),
    h('h1', {}, L.title), h('p', {}, L.summary)));
  let codeN = 0;
  L.blocks.forEach((b, bi) => {
    if (b.type === 'text') wrap.append(h('div', { class: 'prose block', html: md(b.lines.join('\n')) }));
    else if (b.type === 'code') {
      const readonly = b.flags.includes('norun');
      codeN++;
      const { cell } = codeCell({ code: b.lines.join('\n') + '\n', lang: b.lang, title: readonly ? '例（この画面では実行できません）' : 'コード例 ' + codeN + ' · 書き換えOK', key: L.id + '-c' + bi, readonly });
      wrap.append(h('div', { class: 'block' }, cell));
    } else if (b.type === 'challenge') wrap.append(challengeBlock(L, b, bi));
    else if (b.type === 'quiz') wrap.append(quizBlock(L, b));
  });
  const prev = LESSONS[L.index - 1], next = LESSONS[L.index + 1];
  wrap.append(h('nav', { class: 'lnav' },
    prev ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => openLesson(prev.id) }, '← 前へ') : null,
    h('button', { class: 'btn btn-main', type: 'button', onclick: () => { state.done[L.id] = true; save(); next ? openLesson(next.id) : renderHome(); } }, next ? (state.done[L.id] ? '次のレッスンへ →' : '完了して次へ →') : 'コースを修了する')
  ));
  $app.append(wrap);
  window.scrollTo(0, 0);
}

function challengeBlock(L, b, bi) {
  const key = L.id + '-ch';
  const card = h('section', { class: 'challenge block' + (state.passed[L.id] ? ' is-passed' : '') });
  card.append(h('div', { class: 'ch-head' }, h('span', { class: 'chip ' + b.lang }, '練習'), h('h4', {}, 'やってみよう'), h('span', { class: 'passed', html: ICON.check.replace('<svg', '<svg width="14" height="14"') + 'クリア済み' })));
  card.append(h('div', { class: 'prose', html: md(b.prompt) }));
  for (const rid of b.recap || []) { const r = recapPanel(rid); if (r) card.append(r); }
  const initial = state.drafts[key] != null ? state.drafts[key] : b.starter;
  const verdict = h('div', { class: 'verdict', hidden: true, 'aria-live': 'polite' });
  const { cell, ed, out, runBtn } = codeCell({ code: initial, lang: b.lang, title: '解答エディタ', key, onChange: (v) => { state.drafts[key] = v; save(); },
    onReset: (e) => { e.set(b.starter); delete state.drafts[key]; save(); verdict.hidden = true; } });
  card.append(cell);
  const judgeBtn = h('button', { class: 'btn btn-main', type: 'button' }, '実行して判定');
  const hintBtn = b.hint ? h('button', { class: 'btn btn-ghost', type: 'button' }, 'ヒント') : null;
  const ansBtn = h('button', { class: 'btn btn-ghost', type: 'button' }, '解答例');
  card.append(h('div', { class: 'ch-actions' }, judgeBtn, hintBtn, ansBtn), verdict);
  const showVerdict = (kind, ...kids) => { verdict.hidden = false; verdict.className = 'verdict ' + kind; verdict.innerHTML = ''; verdict.append(...kids); };
  const judge = async () => {
    judgeBtn.disabled = true; runBtn.disabled = true;
    try {
      const code = ed.value;
      const res = await execute(code, b.lang, out);
      if (res.loadError) return showVerdict('ng', h('b', {}, '判定できませんでした'), h('span', {}, 'TypeScript の読み込みに失敗しました。通信状況を確認してください。'));
      if (!res.ok) return showVerdict('ng', h('b', {}, (res.diags && res.diags[0] && res.diags[0].syntax ? '構文エラー' : '型エラー') + 'があります'), h('span', {}, '上の出力欄のエラーを直してから、もう一度判定しましょう。'));
      const problems = [];
      if (res.lines.some((l) => l.type === 'uncaught')) problems.push('実行中にエラーが出ています。');
      const got = res.lines.filter((l) => l.type !== 'uncaught').map((l) => l.text).join('\n').split('\n').map((s) => s.replace(/\s+$/, '')).join('\n').trim();
      const want = b.expect.trim();
      const outOK = got === want;
      if (!outOK) problems.push('出力が期待と違います。');
      const stripped = code.replace(/\/\/[^\n]*/g, '');
      for (const r of b.require) { try { if (!new RegExp(r.re).test(stripped)) problems.push(r.msg); } catch (e) {} }
      if (!problems.length) {
        const first = !state.passed[L.id];
        state.passed[L.id] = true; state.solved[L.id] = code; save(); card.classList.add('is-passed');
        showVerdict('ok', h('b', {}, first ? '正解！ クリアです。' : '正解！'), h('span', { style: 'color:var(--ink)' }, 'クイズに答えたら、下のボタンで次のレッスンへ進みましょう。'));
      } else {
        const kids = [h('b', {}, 'もう少し'), h('ul', {}, problems.map((p) => h('li', {}, p)))];
        if (!outOK) kids.push(h('div', { class: 'cmp' }, h('div', {}, h('small', {}, '期待する出力'), h('pre', {}, want)), h('div', {}, h('small', {}, 'あなたの出力'), h('pre', {}, got || '（なし）'))));
        showVerdict('ng', ...kids);
      }
    } finally { judgeBtn.disabled = false; runBtn.disabled = false; }
  };
  judgeBtn.addEventListener('click', judge);
  if (hintBtn) hintBtn.addEventListener('click', () => showVerdict('info', h('b', {}, 'ヒント'), h('div', { class: 'prose', html: md(b.hint) })));
  let confirmAns = false;
  ansBtn.addEventListener('click', () => {
    if (!confirmAns) { confirmAns = true; ansBtn.textContent = 'もう一度押すと解答例を入れます'; setTimeout(() => { confirmAns = false; ansBtn.textContent = '解答例'; }, 3000); return; }
    confirmAns = false; ansBtn.textContent = '解答例';
    ed.set(b.answer);
    showVerdict('info', h('b', {}, '解答例をエディタに入れました'), h('span', {}, '読んで理解したら「実行して判定」を押してみましょう。自分で書き直すとさらに身につきます。'));
  });
  return card;
}

// Collapsible reminder of an earlier lesson's challenge: its prompt and the code the learner wrote (or the model answer)
function recapPanel(id) {
  const R = BY_ID[id]; if (!R) return null;
  const ch = R.blocks.find((x) => x.type === 'challenge'); if (!ch) return null;
  const mine = state.solved[id] || (state.passed[id] && state.drafts[id + '-ch']) || null;
  const code = (mine || ch.starter).replace(/\s+$/, '');
  const body = h('div', { class: 'recap-body' },
    h('div', { class: 'recap-label' }, '問題'),
    h('div', { class: 'prose', html: md(ch.prompt) }),
    h('div', { class: 'recap-label' }, mine ? 'あなたが書いた解答' : '問題のコード（まだ解いていない問題です。レッスンを開いて解いてみましょう）'));
  const ed = makeEditor(code, ch.lang, null, { readonly: true });
  body.append(h('div', { class: 'cell-code' }, ed.el));
  body.append(h('button', { class: 'btn btn-ghost recap-open', type: 'button', onclick: () => openLesson(id) }, 'レッスン' + String(R.index + 1).padStart(2, '0') + 'を開く'));
  return h('details', { class: 'recap' },
    h('summary', {}, h('span', { class: 'recap-tag' }, 'おさらい'), h('span', { class: 'recap-ttl' }, String(R.index + 1).padStart(2, '0') + ' ' + R.title + ' の問題'), h('span', { class: 'recap-chev', 'aria-hidden': 'true' })),
    body);
}

function quizBlock(L, b) {
  const box = h('section', { class: 'quiz block' }, h('h4', {}, '確認クイズ'));
  const saved = state.quiz[L.id] || (state.quiz[L.id] = {});
  b.qs.forEach((q, qi) => {
    // stable shuffle per question
    const order = q.opts.map((_, i) => i);
    let seed = 0; for (const c of L.id + qi) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
    for (let i = order.length - 1; i > 0; i--) { seed = (seed * 1103515245 + 12345) >>> 0; const j = seed % (i + 1); [order[i], order[j]] = [order[j], order[i]]; }
    const qEl = h('div', { class: 'q' }, h('p', {}, (qi + 1) + '. ' + q.q));
    const why = h('p', { class: 'explain', hidden: true }, q.why);
    const tried = new Set(saved[qi] && saved[qi].wrong || []);
    const btns = [];
    const finish = () => { btns.forEach((x) => (x.disabled = true)); why.hidden = false; };
    for (const oi of order) {
      const btn = h('button', { class: 'opt', type: 'button' }, h('span', { class: 'mk' }), h('span', {}, q.opts[oi]));
      btn.dataset.oi = oi;
      const mark = () => {
        if (oi === q.answer) { btn.classList.add('right'); btn.querySelector('.mk').innerHTML = ICON.check.replace('<svg', '<svg width="12" height="12"'); finish(); }
        else { btn.classList.add('wrong'); btn.disabled = true; btn.querySelector('.mk').textContent = '×'; }
      };
      btn.addEventListener('click', () => {
        mark();
        const rec = saved[qi] || (saved[qi] = { wrong: [], ok: false });
        if (oi === q.answer) rec.ok = true; else rec.wrong.push(oi);
        save();
      });
      btns.push(btn); qEl.append(btn);
      if (tried.has(oi)) mark();
      if (saved[qi] && saved[qi].ok && oi === q.answer) mark();
    }
    qEl.append(why);
    box.append(qEl);
  });
  return box;
}

const PLAY_SAMPLES = {
  js: '// 自由に書いて実行できます\nconst nums = [3, 1, 4, 1, 5, 9];\nconst sorted = [...nums].sort((a, b) => a - b);\nconsole.log(sorted);\nconsole.log(`最大: ${Math.max(...nums)}`);\n',
  ts: '// TypeScript も書けます\ninterface Task {\n  title: string;\n  done: boolean;\n}\n\nconst tasks: Task[] = [\n  { title: "TSの勉強", done: true },\n  { title: "アプリを作る", done: false },\n];\n\nconst left = tasks.filter((t) => !t.done);\nconsole.log(`残り ${left.length} 件`);\n',
};
function renderPlay() {
  currentView = 'play'; setTab('play');
  $top.innerHTML = '';
  $top.append(h('span', { class: 'mark', 'aria-hidden': 'true' }, h('span', { class: 'j' }, 'JS'), h('span', { class: 't' }, 'TS')), h('h2', {}, '練習場'));
  $app.innerHTML = '';
  const lang = state.playLang === 'ts' ? 'ts' : 'js';
  if (lang === 'ts') loadTS().catch(() => {});
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '言語' },
    ['js', 'ts'].map((k) => h('button', { type: 'button', class: k, 'aria-pressed': String(k === lang), onclick: () => { state.playLang = k; save(); renderPlay(); } }, k.toUpperCase())));
  $app.append(h('div', { class: 'play-head' }, h('h1', {}, '練習場'), seg));
  const code = state.play[lang] != null ? state.play[lang] : PLAY_SAMPLES[lang];
  const sampleBtn = h('button', { class: 'cbtn', type: 'button' }, '見本');
  const { cell, ed, out } = codeCell({ code, lang, title: lang === 'ts' ? 'main.ts' : 'main.js', key: 'play-' + lang, onChange: (v) => { state.play[lang] = v; save(); }, extraButtons: sampleBtn,
    resetLabel: '空に', onReset: (e) => e.set('') });
  sampleBtn.addEventListener('click', () => { ed.set(PLAY_SAMPLES[lang]); out.hidden = true; });
  $app.append(cell);
  $app.append(h('p', { class: 'play-tips' }, lang === 'ts' ? 'TS モードでは実行前に型チェックが走ります（strict 設定）。型エラーがあると実行されません。' : 'console.log の結果が下に表示されます。5秒以上かかる処理は自動で止まります。'));
  window.scrollTo(0, 0);
}

document.getElementById('tab-course').addEventListener('click', () => { if (currentView === 'home') window.scrollTo(0, 0); renderHome(); });
document.getElementById('tab-play').addEventListener('click', renderPlay);
renderHome();
