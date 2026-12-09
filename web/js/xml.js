/**
 * Minimaler XML-Parser (reines JS, läuft im Browser und in Node).
 * Reicht für MuseScore-.mscx-Strukturen: Elemente, Attribute, Text,
 * Kommentare, Deklarationen. Kein DTD/Entity-Handling (mscx enthält keine).
 */

export function parseXml(text) {
  let i = 0;
  const n = text.length;

  function skipMisc() {
    // Kommentare, Whitespace, XML-Deklaration zwischen Tags
    for (;;) {
      while (i < n && /\s/.test(text[i])) i++;
      if (text.startsWith('<!--', i)) {
        const end = text.indexOf('-->', i);
        if (end < 0) throw new Error('XML: Kommentar nicht geschlossen');
        i = end + 3;
      } else if (text.startsWith('<?', i)) {
        const end = text.indexOf('?>', i);
        if (end < 0) throw new Error('XML: Deklaration nicht geschlossen');
        i = end + 2;
      } else if (text.startsWith('<!', i)) {
        const end = text.indexOf('>', i);
        if (end < 0) throw new Error('XML: Deklaration nicht geschlossen');
        i = end + 1;
      } else {
        return;
      }
    }
  }

  function parseName() {
    const start = i;
    while (i < n && !/[\s/>=]/.test(text[i])) i++;
    return text.slice(start, i);
  }

  function parseAttrs() {
    const attrs = {};
    for (;;) {
      while (i < n && /\s/.test(text[i])) i++;
      if (i >= n || text[i] === '>' || text.startsWith('/>', i)) return attrs;
      const name = parseName();
      if (text[i] !== '=') throw new Error(`XML: Attribut ${name} ohne Wert`);
      i++; // =
      while (i < n && /\s/.test(text[i])) i++;
      const q = text[i];
      if (q !== '"' && q !== "'") throw new Error(`XML: Attribut ${name}:-quote erwartet`);
      const end = text.indexOf(q, i + 1);
      if (end < 0) throw new Error(`XML: Attribut ${name} nicht geschlossen`);
      attrs[name] = text.slice(i + 1, end);
      i = end + 1;
    }
  }

  function parseElement() {
    if (text[i] !== '<') throw new Error('XML: < erwartet');
    i++;
    const tag = parseName();
    const attrs = parseAttrs();
    const el = { tag, attrs, children: [], text: '' };
    if (text.startsWith('/>', i)) { i += 2; return el; }
    if (text[i] !== '>') throw new Error(`XML: ${tag} nicht geschlossen`);
    i++;
    // Inhalt bis zum schließenden Tag
    let textBuf = '';
    for (;;) {
      if (text[i] === undefined) throw new Error(`XML: ${tag} nie geschlossen`);
      if (text.startsWith('</', i)) {
        i += 2;
        const close = parseName();
        if (close !== tag) throw new Error(`XML: </${close}> passt nicht zu <${tag}>`);
        while (i < n && text[i] !== '>') i++;
        i++;
        el.text = textBuf.trim();
        return el;
      }
      if (text.startsWith('<!--', i)) {
        const end = text.indexOf('-->', i);
        if (end < 0) throw new Error('XML: Kommentar nicht geschlossen');
        i = end + 3;
        continue;
      }
      if (text.startsWith('<?', i)) {
        const end = text.indexOf('?>', i);
        if (end < 0) throw new Error('XML: Deklaration nicht geschlossen');
        i = end + 2;
        continue;
      }
      if (text.startsWith('<!', i)) {
        const end = text.indexOf('>', i);
        if (end < 0) throw new Error('XML: Deklaration nicht geschlossen');
        i = end + 1;
        continue;
      }
      if (text[i] === '<') {
        el.text += textBuf; textBuf = '';
        el.children.push(parseElement());
        continue;
      }
      textBuf += text[i];
      i++;
    }
  }

  skipMisc();
  if (text[i] !== '<') throw new Error('XML: Wurzelelement erwartet');
  const root = parseElement();
  return root;
}

/** Hilfsfunktionen: Kind-Elemente nach Tag finden. */
export function children(el, tag) {
  return el.children.filter((c) => c.tag === tag);
}

export function child(el, tag) {
  return el.children.find((c) => c.tag === tag) || null;
}

export function textOf(el, tag) {
  const c = child(el, tag);
  return c ? c.text : null;
}
