/* Erzeugt src/letters.blood aus den Unicode-Tabellen der laufenden V8. */
const fs = require('fs'), path = require('path');
function table(name, doc, re) {
  const R = []; let s = -1;
  for (let c = 0x80; c <= 0x110000; c++) {
    const hit = c < 0x110000 && !(c >= 0xd800 && c < 0xe000) && re.test(String.fromCodePoint(c));
    if (hit && s < 0) s = c;
    if (!hit && s >= 0) { R.push(s, c - 1); s = -1; }
  }
  const rows = []; for (let i = 0; i < R.length; i += 16) rows.push('    ' + R.slice(i, i + 16).map((x) => '0x' + x.toString(16)).join(', ') + ',');
  return `/// ${doc}\npriv const ${name}: [u32; ${R.length}] = [\n${rows.join('\n')}\n]\n`;
}
fs.writeFileSync(path.join(__dirname, '../src/letters.blood'), `/// Zeichenklassen ab U+0080 als Bereichspaare, erzeugt aus V8 (Unicode ${process.versions.unicode})
/// mit \`tests/gen-letters.cjs\`.
namespace federapp.letters

${table('LETTERS', '`\\p{L}` und `\\p{N}`.', /[\p{L}\p{N}]/u)}
${table('CASED', '`\\p{Cased}`.', /\p{Cased}/u)}
${table('IGNORABLE', '`\\p{Case_Ignorable}`.', /\p{Case_Ignorable}/u)}
priv fn within(t: [u32], c: u32) -> bool {
    let lo: u64 = 0
    let hi = t.len() / 2
    while lo < hi {
        let mid = (lo + hi) / 2
        if c > t[mid * 2 + 1] { lo = mid + 1 } else { hi = mid }
    }
    lo * 2 < t.len() && c >= t[lo * 2]
}

/// Buchstabe oder Ziffer?
pub fn is_letter_or_number(c: u32) -> bool { if c < 128 { std.text.is_ascii_alnum(c.to_u8()) } else { within(LETTERS, c) } }
/// Gross- oder Kleinbuchstabe, auch ohne Gegenstueck?
pub fn is_cased(c: u32) -> bool { if c < 128 { std.text.is_ascii_alpha(c.to_u8()) } else { within(CASED, c) } }
/// Zaehlt beim Schluss-Sigma nicht mit?
pub fn is_case_ignorable(c: u32) -> bool { if c < 128 { c == '\\'' || c == '.' || c == ':' || c == '^' || c == '\`' } else { within(IGNORABLE, c) } }

test "Buchstaben" {
    assert is_letter_or_number(0xe4) && is_letter_or_number(0x4e00) && !is_letter_or_number(0x20ac) && !is_letter_or_number(0x10FFFF)
    assert is_cased(0xaa) && is_case_ignorable(0x301) && !is_case_ignorable('a')
}
`);
