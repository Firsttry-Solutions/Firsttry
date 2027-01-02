// Source check (TypeScript reader): no code of the gadget UI turns a string into page markup except through safe_dom (html tagged template + setSafeHtml). Negative tests plant each spelling.
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findHtmlSinks } from '../support/html_sinks.mts';

const ROOT = join(__dirname, '..', '..');
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'src/gadget-ui'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter((f) => /\.(ts|tsx|js|mjs)$/.test(f) && !/(\.test\.|\/__tests__\/|\/dist\/|node_modules)/.test(f));

describe('real tree', () => {
  it('reads the gadget UI sources (a checkout without git or an empty list fails here)', () => { expect(files.length).toBeGreaterThan(60); expect(files).toContain('src/gadget-ui/src/main.ts'); expect(files).toContain('src/gadget-ui/src/safe_dom.ts'); });
  it('no source file of the gadget UI has a raw markup sink', () => {
    const found = files.flatMap((f) => findHtmlSinks(f, readFileSync(join(ROOT, f), 'utf8')).map((s) => `${f}:${s.line} ${s.kind}: ${s.text}`));
    expect(found).toEqual([]);
  });
  it('the main page uses the typed wrapper: setHTML takes SafeHtml', () => { expect(readFileSync(join(ROOT, 'src/gadget-ui/src/main.ts'), 'utf8')).toMatch(/function setHTML\(id: string, value: SafeHtml\)/); });
});
describe('planted spellings are found (each would be red)', () => {
  const bad: Array<[string, string]> = [
    ['plain assignment', 'el.innerHTML = value;'], ['no semicolon', 'el.innerHTML = value\nnext()'], ['trailing comment', 'el.innerHTML = `<b>${v}</b>`; // safe'], ['element access', 'el["innerHTML"] = v;'],
    ['concatenation', 'el.innerHTML = "<b>" + v + "</b>";'], ['plus equals', 'el.innerHTML += v;'], ['outerHTML', 'el.outerHTML = v;'], ['srcdoc', 'frame.srcdoc = v;'], ['Object.assign', 'Object.assign(el, { innerHTML: v });'],
    ['insertAdjacentHTML', 'el.insertAdjacentHTML("beforeend", v);'], ['createContextualFragment', 'range.createContextualFragment(v);'], ['setHTMLUnsafe', 'el.setHTMLUnsafe(v);'], ['document.write', 'document.write(v);'],
    ['constant non-empty template', 'el.innerHTML = `<b>fixed</b>`;'], ['computed key (concatenation)', 'el["inner" + "HTML"] = v;'], ['computed key (const alias)', 'const K = "outer" + "HTML"; el[K] = v;'], ['onclick attribute', 'el.setAttribute("onclick", v);'], ['untyped setHTML', 'function setHTML(id: string, value: string) { }'],
    ['DOMParser outside safe_dom', 'new DOMParser().parseFromString(v, "text/html");'],
    // spellings added after review
    ['insertAdjacentHTML through a computed key', 'el["insertAdjacentHTML"]("beforeend", v);'], ['insertAdjacentHTML through a const key', 'const K = "insertAdjacent" + "HTML"; el[K]("beforeend", v);'],
    ['logical-and assignment', 'el.innerHTML &&= v;'], ['logical-or assignment', 'el.innerHTML ||= v;'], ['nullish assignment', 'el.innerHTML ??= v;'],
    ['array destructuring target', '[el.innerHTML] = [v];'], ['object destructuring target', '({ a: el.innerHTML } = { a: v });'], ['for-of target', 'for (el.innerHTML of [v]) {}'],
    ['Reflect.set', 'Reflect.set(el, "innerHTML", v);'], ['Object.defineProperty', 'Object.defineProperty(el, "outerHTML", { value: v });'],
    ['document.write alias', 'const w = document.write; w(v);'], ['document.write through a computed key', 'document["write"](v);'], ['document.write alias through a variable', 'const d = document; d.writeln(v);'],
    ['parseHTMLUnsafe', 'Document.parseHTMLUnsafe(v);'], ['setAttribute name from a const', 'const N = "onclick"; el.setAttribute(N, v);'], ['setAttribute name built from parts', 'el.setAttribute("on" + "error", v);'],
    ['setAttribute with an unknown name', 'function f(n: string) { el.setAttribute(n, v); }'], ['setAttributeNS', 'el.setAttributeNS(null, "onclick", v);'], ['setAttribute srcdoc', 'el.setAttribute("srcdoc", v);'],
    ['href from a value', 'a.href = value;'], ['src from a value', 'img.src = value;'], ['href attribute from a value', 'a.setAttribute("href", value);'], ['formaction from a value', 'b.formAction = value;'], ['style attribute from a value', 'el.setAttribute("style", value);'],
    ['new Function', 'new Function(v)();'], ['Function call', 'Function(v)();'], ['eval', 'eval(v);'], ['text timer (string)', 'setTimeout("alert(1)", 10);'], ['text timer (template)', 'setInterval(`${v}()`, 10);'], ['text timer (concatenation)', 'setTimeout("f(" + v + ")", 10);'],
    ['cast to SafeHtml', 'const h = v as unknown as SafeHtml;'], ['angle-bracket cast to SafeHtml', 'const h = <SafeHtml>v;'], ['new SafeHtml', 'new SafeHtml(v, k);'], ['SafeHtml.prototype', 'Object.create(SafeHtml.prototype);'],
    ['html called as a function', 'const h = html(["<b>" + v + "</b>"]);'], ['lower-case handler key in an element builder call', 'el("button", { onclick: "x" });'],
  ];
  for (const [name, code] of bad) it(name, () => { expect(findHtmlSinks('src/gadget-ui/src/x.ts', code).length, code).toBeGreaterThan(0); });
  it('allowed: blob addresses, the support address, constant names, a tagged template, camel-case callback names', () => {
    const ok = 'const url = URL.createObjectURL(blob); a.href = url; a.href = URL.createObjectURL(b); link.href = SUPPORT_URL; el.setAttribute("href", url); el.setAttribute("class", v); el.setAttribute("aria-live", "polite");\nconst h = html`<b>${v}</b>`; mount({ onRefresh: () => 1, onChange: () => 2 }); setTimeout(() => 1, 10); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);';
    expect(findHtmlSinks('src/gadget-ui/src/x.ts', ok)).toEqual([]);
    expect(findHtmlSinks('src/gadget-ui/src/x.ts', 'function setAttr(e: Element, k: string, v: string) { if (/^(on|srcdoc$)/i.test(k)) return; e.setAttribute(k, v); }')).toEqual([]);
  });
  it('clearing with the empty string and reading innerHTML are fine', () => {
    expect(findHtmlSinks('src/gadget-ui/src/x.ts', 'el.innerHTML = ""; el.innerHTML = \'\'; const s = el.innerHTML; el["innerHTML"] = ``;')).toEqual([]);
  });
});
