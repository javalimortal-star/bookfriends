const path = require('node:path').posix;
const postcss = require('postcss');
const { FORMAT_ROOT, formattingRules, inlineFormatting, elementStyle } = require('./formatting');

// Never pass the book's CSS to the site. Rebuild a small set of text rules,
// scoped to the chapter, using generated family names and book-local assets.
const FONT_ROOT = '#chapter-content.book-fonts';
const FONT = /\.(ttf|otf|woff2?)$/i;
const MB = 1024 * 1024;

function localPath(base, href) {
  try {
    const rel = decodeURIComponent(href.split(/[?#]/)[0]);
    if (!rel || /^\/|[:\\\p{Cc}]/u.test(rel)) return null;
    const file = path.join(path.dirname(base), rel);
    return file.startsWith('../') ? null : file;
  } catch {
    return null;
  }
}

const unquote = s => s.trim().replace(/^(['"])(.*)\1$/, '$2');
const familyKey = s => unquote(s).replace(/\s+/g, ' ').toLowerCase();
const faceStyle = s => /^(normal|italic|oblique)$/.test(s) ? s : null;
const faceWeight = s => /^(normal|bold|[1-9]00)$/.test(s) ? s : null;

// A common EPUB pattern is a <body class="calibre">. The importer's article
// replaces that body, so its rules need to apply to the article itself.
function selectorsFor(selector, bodyClasses) {
  if (!selector || selector.length > 160) return [];
  const parts = selector.replace(/([>+])/g, ' $1 ').trim().split(/\s+/);
  if (parts.length > 7) return [];
  const combinator = part => part === '>' || part === '+';
  for (const [i, part] of parts.entries()) {
    if (combinator(part)) {
      if (!i || i === parts.length - 1 || combinator(parts[i - 1])) return [];
      continue;
    }
    const simple = part.replace(/:(first|last)-(child|of-type)$/, '');
    if (!simple) return [];
    const [tag, ...classes] = simple.split('.');
    if (tag && !/^(html|body|h[1-6]|p|div|span|blockquote|strong|b|em|i|small|a|figcaption|figure|hr)$/.test(tag)) return [];
    if (classes.some(c => !/^[-_a-zA-Z][-\w]*$/.test(c) || /^(nav|para-badge|font-panel|reader-bottombar|comment-panel)$/.test(c))) return [];
  }
  if (parts[0] === 'html' && parts.length > 1) {
    parts.shift();
    if (parts[0] === '+') return [];
    if (parts[0] === '>') parts.shift();
  }
  const [tag, ...classes] = parts[0].split('.');
  const root = tag === 'body' || tag === 'html';
  const result = root ? [] : [' ' + parts.join(' ')];
  // "p + p" stays inside the article. "body + p" would select outside it.
  if (parts[1] !== '+' && (root || !tag) && classes.every(c => bodyClasses.includes(c))) {
    result.push(['', ...parts.slice(1)].join(' '));
  }
  return result;
}

function textRules(rule, families) {
  const out = [];
  let size;
  let font;
  for (const decl of rule.nodes) {
    if (decl.type !== 'decl') continue;
    const prop = decl.prop.toLowerCase();
    const value = decl.value.trim().toLowerCase();
    if (prop === 'font-family') {
      font = postcss.list.comma(value).map(name => families.get(familyKey(name))).find(Boolean);
    } else if ((prop === 'font-style' && faceStyle(value)) ||
               (prop === 'font-weight' && faceWeight(value)) ||
               (prop === 'font-variant' && value === 'small-caps')) {
      out.push(prop + ':' + value);
    } else if (prop === 'font-size' && /^\d{0,3}\.?\d{1,6}(em|%)$/.test(value)) {
      size = parseFloat(value) / (value.endsWith('%') ? 100 : 1);
    }
  }
  if (font) {
    out.push('font-family:' + font + ',var(--reader-font)');
    // Absolute sizes and nested ems can undo the reader's size preference.
    if (size && size !== 1) {
      const scale = Math.min(1.4, Math.max(0.85, size));
      out.push('font-size:min(var(--book-size-limit),calc(var(--reader-size) * ' + scale + '))');
      if (scale > 1) out.push('line-height:max(1.12em,var(--reader-leading))');
    }
  }
  return out.join(';');
}

// Retain only the publication identifiers and the original embedded resources
// needed by the EPUB reading system. No book markup is attached to the page.
const xml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const uri = file => file.split('/').map(encodeURIComponent).join('/');
function fontResources(zip, $opf, fonts, faces) {
  const uid = $opf('package').attr('unique-identifier') || '';
  const identifiers = $opf('metadata').children().toArray()
    .filter(el => /(^|:)identifier$/.test(el.tagName))
    .map(el => '<dc:identifier id="' + xml(el.attribs.id || '') + '">' + xml($opf(el).text()) + '</dc:identifier>').join('');
  const items = Object.keys(fonts).map((file, i) =>
    '<item id="f' + i + '" href="' + uri(file) + '" media-type="font/' + file.match(FONT)[1].toLowerCase() + '"/>').join('');
  const resources = {
    'META-INF/container.xml': '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="fonts.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'fonts.opf': '<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="' + xml(uid) + '">' +
      '<metadata>' + identifiers + '</metadata><manifest><item id="page" href="fonts.xhtml" media-type="application/xhtml+xml"/>' +
      items + '</manifest><spine><itemref idref="page"/></spine></package>',
    'fonts.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><head><style>' + [...faces].join('\n') + '</style></head><body/></html>',
  };
  const entry = zip.getEntry('META-INF/encryption.xml');
  if (entry && entry.header.size <= 128 * 1024) resources[entry.entryName] = entry.getData().toString('utf8');
  return resources;
}

function buildTypography(zip, $opf, manifest, opfDir, documents, pieces, parts, content) {
  const files = new Set([...manifest.values()].map(item => path.join(opfDir, item.href)));
  const sources = new Map();
  const fonts = Object.create(null);
  const families = new Map();
  const faces = new Set();
  let cssBytes = 0;
  let fontBytes = 0;

  function fontFace(rule, base) {
    const props = Object.fromEntries(rule.nodes.filter(n => n.type === 'decl').map(n => [n.prop.toLowerCase(), n.value]));
    const name = familyKey(props['font-family'] || '');
    if (!name || faces.size >= 64) return;
    for (const m of (props.src || '').matchAll(/url\(\s*([^)]*)\)/gi)) {
      const file = localPath(base, unquote(m[1]));
      if (!file || !FONT.test(file) || !files.has(file)) continue;
      if (!fonts[file]) {
        const entry = zip.getEntry(file);
        if (!entry || !entry.header.size || entry.header.size > 4 * MB || fontBytes + entry.header.size > 12 * MB) continue;
        fonts[file] = entry.getData().toString('base64');
        fontBytes += entry.header.size;
      }
      if (!families.has(name)) families.set(name, 'BFBook' + families.size);
      const weight = faceWeight(props['font-weight']) || 'normal';
      const style = faceStyle(props['font-style']) || 'normal';
      faces.add('@font-face{font-family:' + families.get(name) + ';font-weight:' + weight + ';font-style:' + style +
        ';font-display:swap;src:url("' + uri(file) + '")}');
      break;
    }
  }

  // Stylesheets may be shared by hundreds of sections. Parse each just once,
  // including linked @imports, before matching families (often defined last).
  function readSheet(base, inline) {
    if (!base) return null;
    const key = inline === undefined ? base : path.dirname(base) + '\0' + inline;
    if (sources.has(key)) return sources.get(key);
    if (sources.size >= 256) return null;
    const sheet = { imports: [], rules: [] };
    sources.set(key, sheet);
    const entry = inline === undefined && files.has(base) && /\.css$/i.test(base) && zip.getEntry(base);
    if (!entry && inline === undefined) return null;
    cssBytes += entry ? entry.header.size : Buffer.byteLength(inline);
    if (cssBytes > 2 * MB) return null;
    let ast;
    try { ast = postcss.parse(entry ? entry.getData().toString('utf8') : inline, { from: undefined }); }
    catch { return null; }
    for (const node of ast.nodes) {
      if (node.type === 'rule') sheet.rules.push(node);
      if (node.type !== 'atrule') continue;
      if (node.name.toLowerCase() === 'font-face' && node.nodes) fontFace(node, base);
      if (node.name.toLowerCase() === 'import') {
        const href = node.params.match(/^(?:url\(\s*)?["']?([^'")\s]+)/i)?.[1];
        if (href) sheet.imports.push(localPath(base, href));
      }
    }
    return sheet;
  }

  const docs = new Map();
  for (const [file, doc] of documents) {
    const seen = new Set();
    const rules = [];
    function include(sheet) {
      if (!sheet || seen.has(sheet)) return;
      seen.add(sheet);
      for (const href of sheet.imports) include(readSheet(href));
      if (sheet.rules.length) rules.push(sheet.rules);
    }
    for (const style of doc.styles) {
      if (style.href) include(readSheet(localPath(file, style.href)));
      else if (style.css) include(readSheet(file, style.css));
    }
    docs.set(file, rules);
  }
  const sheets = [];
  const byDoc = new Map();
  const compiled = new Map();
  let outputBytes = 0;
  for (const [file, sources] of docs) {
    const { bodyClasses } = documents.get(file);
    const ids = [];
    for (const rules of sources) {
      if (!rules.length) continue;
      if (!compiled.has(rules)) compiled.set(rules, new Map());
      const cache = compiled.get(rules);
      const key = bodyClasses.join(' ');
      if (!cache.has(key)) {
        const css = [];
        for (const rule of rules) {
          if (rule.selector.length > 2048) continue;
          const selectors = rule.selectors.flatMap(s => selectorsFor(s, bodyClasses));
          if (!selectors.length) continue;
          for (const [root, declarations] of [
            [FONT_ROOT, faces.size && textRules(rule, families)],
            [FORMAT_ROOT, formattingRules(rule)],
          ]) {
            if (!declarations) continue;
            const line = selectors.map(s => root + s).join(',') + '{' + declarations + '}';
            outputBytes += line.length;
            if (outputBytes > MB) return null;
            css.push(line);
          }
        }
        cache.set(key, css.length ? sheets.push(css.join('\n')) - 1 : null);
      }
      if (cache.get(key) !== null) ids.push(cache.get(key));
    }
    const body = elementStyle(documents.get(file).bodyStyle);
    if (body) ids.push(sheets.push(FORMAT_ROOT + '{' + body + '}') - 1);
    byDoc.set(file, ids);
  }
  const hasFonts = sheets.some(css => css.includes('font-family:BFBook'));
  const chapters = content.map(() => []);
  for (const { chapter, file } of pieces) {
    for (const id of byDoc.get(file)) if (!chapters[chapter].includes(id)) chapters[chapter].push(id);
  }
  for (const [idx, chapter] of content.entries()) {
    const inline = inlineFormatting(parts[idx], chapter.contentHtml);
    if (inline && (outputBytes += inline.length) <= MB) chapters[idx].push(sheets.push(inline) - 1);
  }
  if (!hasFonts && !sheets.some(css => css.includes(FORMAT_ROOT))) return null;
  return {
    fonts: hasFonts ? fonts : {},
    resources: hasFonts ? fontResources(zip, $opf, fonts, faces) : null,
    sheets, chapters,
  };
}

module.exports = { buildTypography };
