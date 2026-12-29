/* Erzeugt src/mcp_collate.blood: Sortiergewichte wie localeCompare(x, 'de').
 * cc tools/gen-collate.c -licui18n -licuuc -o /tmp/gen-collate && /tmp/gen-collate > src/mcp_collate.blood */
#include <stdio.h>
#include <stdlib.h>
#include <unicode/ucol.h>
#include <unicode/ucoleitr.h>
#include <unicode/ustring.h>
static const unsigned R[][2] = {{0x0,0x24F},{0x300,0x3FF},{0x400,0x45F},{0x1E00,0x1EFF},{0x2000,0x209F},{0x20A0,0x20C0},
  {0x2100,0x214F},{0x2190,0x23FF},{0x2460,0x24FF},{0x2500,0x27BF},{0x2B00,0x2B55},{0xFB00,0xFB06},{0xFE00,0xFE0F},{0xFEFF,0xFEFF},
  {0x1F300,0x1F64F},{0x1F680,0x1F6FF},{0x1F7E0,0x1F7EB},{0x1F900,0x1F9FF},{0x1FA70,0x1FAFF}};
#define NR (sizeof R / sizeof *R)
typedef struct { unsigned p, s, t; } ce;
static ce all[20000]; static int cnt[8000], nall, ncp;
static unsigned lv[3][20000]; static int nl[3];
static int cmp(const void *a, const void *b) { unsigned x = *(unsigned *)a, y = *(unsigned *)b; return (x > y) - (x < y); }
static int rank(int l, unsigned v) { return v ? (int)((unsigned *)bsearch(&v, lv[l], nl[l], 4, cmp) - lv[l]) + 1 : 0; }
int main(void) {
  UErrorCode e = U_ZERO_ERROR;
  UCollator *c = ucol_open("de", &e);
  for (unsigned r = 0; r < NR; r++) for (unsigned u = R[r][0]; u <= R[r][1]; u++) {
    UChar s[2]; int n = 0; U16_APPEND_UNSAFE(s, n, u);
    UCollationElements *it = ucol_openElements(c, s, n, &e);
    int32_t o; int start = nall;
    while ((o = ucol_next(it, &e)) != UCOL_NULLORDER) {
      unsigned x = (unsigned)o;
      if ((x & 0xC0) == 0xC0 && nall > start) { /* zweite Haelfte eines 64-Bit-Gewichts */
        all[nall-1].p |= x >> 16; all[nall-1].s |= (x >> 8) & 0xff; all[nall-1].t |= x & 0x3f;
      } else { all[nall].p = x & 0xffff0000u; all[nall].s = x & 0xff00; all[nall].t = (x & 0xff) << 8; nall++; }
    }
    ucol_closeElements(it);
    cnt[ncp++] = nall - start;
  }
  if (U_FAILURE(e)) return 1;
  for (int l = 0; l < 3; l++) {
    int n = 0;
    for (int i = 0; i < nall; i++) { unsigned v = l == 0 ? all[i].p : l == 1 ? all[i].s : all[i].t; if (v) lv[l][n++] = v; }
    qsort(lv[l], n, 4, cmp);
    for (int i = 0; i < n; i++) if (!nl[l] || lv[l][nl[l]-1] != lv[l][i]) lv[l][nl[l]++] = lv[l][i];
  }
  fprintf(stderr, "%d Zeichen, %d Gewichte, Stufen %d/%d/%d\n", ncp, nall, nl[0], nl[1], nl[2]);
  if (nl[0] > 0xfff || nl[1] > 0xff || nl[2] > 0xff) return 2;
  printf("/// Erzeugt von tools/gen-collate.c (ICU, CLDR-Sortierung \"de\") - nicht von Hand aendern.\nnamespace federwerk.mcp_search\n\n"
         "/// Je Bereich: Startzeichen (hex), `:`, dann je Zeichen seine Gewichte zu 7 Hexziffern\n/// (3 primaer, 2 sekundaer, 2 tertiaer), mit `,` getrennt.\npriv const WEIGHTS: [str; %d] = [\n", (int)NR);
  int i = 0, k = 0;
  for (unsigned r = 0; r < NR; r++) {
    printf("    \"%x:", R[r][0]);
    for (unsigned u = R[r][0]; u <= R[r][1]; u++, k++) {
      if (u > R[r][0]) putchar(',');
      for (int j = 0; j < cnt[k]; j++, i++) printf("%03x%02x%02x", rank(0, all[i].p), rank(1, all[i].s), rank(2, all[i].t));
    }
    printf("\",\n");
  }
  printf("]\n");
  return 0;
}
