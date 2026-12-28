const cheerio = require('cheerio');
const postcss = require('postcss');

const FORMAT_ROOT = '#chapter-content.book-layout';

// Rebuild lengths from numbers and known CSS units only. No functions, URLs,
// CSS variables or negative margins from an untrusted stylesheet.
function length(value) {
  const match = value.match(/^(\d{1,5}(?:\.\d{1,8})?|\.\d{1,8})(em|rem|%|pt|pc|px|mm|cm|in)?$/);
  if (!match) return null;
  const n = Number(match[1]);
  if (!n) return '0px';
  if (!match[2]) return null;
  if (match[2] === 'rem') return 'calc(var(--reader-size) * ' + n + ')';
  return n + match[2];
}

const SIDES = ['top', 'right', 'bottom', 'left'];
function spacing(prop, value, out) {
  const [kind, side] = prop.split('-');
  const values = value.split(/\s+/);
  if (values.length > (side ? 1 : 4)) return;
  const sizes = values.map(v => v === 'auto' && kind === 'margin' ? v : length(v));
  if (sizes.includes(null)) return;
  const [top, right = top, bottom = top, left = right] = sizes;
  const expanded = side ? [top] : [top, right, bottom, left];
  expanded.forEach((size, index) => {
    const edge = side || SIDES[index];
    const vertical = edge === 'top' || edge === 'bottom';
    const limit = vertical ? '6em' : 'var(--book-inset)';
    const css = size === 'auto' || size === '0px' ? size : 'min(' + limit + ',' + size + ')';
    out.push(kind + '-' + edge + ':' + css);
    if (edge === 'left') out.push('--book-' + kind + '-left:' + (size === 'auto' ? '0px' : css));
  });
}

function indent(value) {
  const hanging = value.startsWith('-');
  const size = length(hanging ? value.slice(1) : value);
  if (!size || size === '0px') return size;
  // A verse may have a hanging first line. It can occupy the space the
  // publisher left beside this block, never the edge of the phone.
  if (hanging) return 'max(calc(0px - ' + size + '),calc(0px - var(--book-margin-left) - var(--book-padding-left)))';
  if (size.endsWith('%')) return Math.min(parseFloat(size), 25) + '%';
  return 'min(4em,25vw,' + size + ')';
}

function lineHeight(value) {
  const relative = value.match(/^(\d{1,4}(?:\.\d{1,8})?|\.\d{1,8})(em|%)?$/);
  if (relative) {
    const ratio = Number(relative[1]) / (relative[2] === '%' ? 100 : 1);
    if (!ratio) return null; // zero is often used on decorative spans
    return Math.max(1.1, Math.min(ratio, 2.25));
  }
  const size = length(value);
  return size && size !== '0px' ? 'clamp(1.1em,' + size + ',2.25em)' : null;
}

function formattingRules(rule) {
  const out = [];
  for (const decl of rule.nodes) {
    if (decl.type !== 'decl') continue;
    const prop = decl.prop.toLowerCase();
    const value = decl.value.trim().toLowerCase();
    if (prop === 'text-align' && /^(left|right|center|justify|start|end)$/.test(value)) {
      out.push(prop + ':' + value);
    } else if (prop === 'text-indent') {
      const size = indent(value);
      if (size) out.push('text-indent:' + size);
    } else if (prop === 'line-height') {
      const height = lineHeight(value);
      if (height) out.push('line-height:var(--manual-leading,' + height + ')');
    } else if (/^(margin|padding)(-(top|bottom|left|right))?$/.test(prop)) {
      spacing(prop, value, out);
    }
  }
  return out.join(';');
}

// A style attribute is discarded during sanitization. Read just the supported
// declarations and address the corresponding block in the sanitized chapter.
// Never store the attribute itself or add markers to pre-existing chapters.
function elementStyle({ style, align }) {
  const alignment = /^(left|center|right|justify)$/i.test(align) ? 'text-align:' + align.toLowerCase() : '';
  if (!style || style.length > 4096) return alignment;
  try {
    return [alignment, formattingRules(postcss.parse(style, { from: undefined }))].filter(Boolean).join(';');
  } catch {
    return alignment;
  }
}

function inlineFormatting(parts, cleanHtml) {
  if (!parts.some(s => /\s(?:style|align)=/i.test(s))) return '';
  const blocks = 'p,blockquote,h1,h2,h3,h4,h5,h6,figure,figcaption,div,hr';
  const source = cheerio.load(parts.join('\n'), null, false)(blocks).toArray();
  const $ = cheerio.load(cleanHtml, null, false);
  const clean = $(blocks).toArray();
  if (source.length !== clean.length) return '';
  const css = [];
  for (let i = 0; i < source.length; i++) {
    const el = clean[i];
    if (source[i].tagName !== el.tagName) return '';
    const style = elementStyle(source[i].attribs);
    if (!style) continue;
    const p = el.attribs['data-p'];
    let selector = '';
    if (/^\d+$/.test(p)) {
      selector = ' ' + el.tagName + '[data-p="' + p + '"]';
    } else {
      for (let node = el; node && node.type === 'tag'; node = node.parent) {
        selector = '>' + node.tagName + ':nth-child(' + ($(node).prevAll().length + 1) + ')' + selector;
      }
    }
    css.push(FORMAT_ROOT + selector + '{' + style + '}');
  }
  return css.join('\n');
}

module.exports = { FORMAT_ROOT, formattingRules, inlineFormatting, elementStyle };
