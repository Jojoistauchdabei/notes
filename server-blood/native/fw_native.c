/* Schmale C-Schicht auf libsqlite3, libcrypto und libcurl.
 *
 * Bloods eigene Krypto-, TLS- und SQLite-Pakete sind Pre-Alpha. Nutzerdaten und
 * Zugangsdaten laufen deshalb ausschliesslich ueber die etablierten Bibliotheken.
 * Regeln: keine Besitzuebergabe von Zeigern an Blood (nur undurchsichtige u64-
 * Handles), jede Laenge wird geprueft, Rueckgabe < 0 heisst Fehler. */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <curl/curl.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <ftw.h>
#include <limits.h>
#include <malloc.h>
#include <netdb.h>
#include <openssl/bn.h>
#include <openssl/core_names.h>
#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/kdf.h>
#include <openssl/param_build.h>
#include <openssl/rand.h>
#include <pthread.h>
#include <stdatomic.h>
#include <sqlite3.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/eventfd.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/vfs.h>
#include <time.h>
#include <unistd.h>
#include <sys/statvfs.h>

/* ---- Globale Reihenfolge ----
 * Node fuehrt synchronen Code am Stueck aus; viele Pruef-dann-Schreib-Folgen
 * verlassen sich darauf. Dieselbe Garantie gibt hier ein rekursiver Mutex. Er
 * darf nie ueber Netzwerkzugriffe oder scrypt gehalten werden. */
static pthread_mutex_t g_lock;
static pthread_once_t g_once = PTHREAD_ONCE_INIT;
static void init_once(void) {
  pthread_mutexattr_t a;
  pthread_mutexattr_init(&a);
  pthread_mutexattr_settype(&a, PTHREAD_MUTEX_RECURSIVE);
  pthread_mutex_init(&g_lock, &a);
  pthread_mutexattr_destroy(&a);
  curl_global_init(CURL_GLOBAL_DEFAULT);
  /* Bloods Laufzeit hebt die mmap-Schwelle auf 32 MB an. Freigegebene Dokument-
   * puffer blieben damit im Prozess haengen; so gehen sie sofort ans System. */
  mallopt(M_MMAP_THRESHOLD, 1 << 20);
  mallopt(M_TRIM_THRESHOLD, 4 << 20);
}
void fw_lock(void) { pthread_once(&g_once, init_once); pthread_mutex_lock(&g_lock); }
/* Laufende Anfragen halten g_active lesend; nur wenn keine laeuft, darf Db.trim
 * Datenbanken schliessen, deren Handles sonst noch jemand benutzen koennte. */
static pthread_rwlock_t g_active = PTHREAD_RWLOCK_INITIALIZER;
static void outside_reset(void);
void fw_enter(void) { outside_reset(); pthread_rwlock_rdlock(&g_active); }
void fw_leave(void) { pthread_rwlock_unlock(&g_active); }
int32_t fw_try_alone(void) { return pthread_rwlock_trywrlock(&g_active) == 0; }
/* Fuer wen dieser Thread gerade arbeitet; 0 = ohne Konto. */
static _Thread_local uint64_t t_owner;
void fw_owner_set(const uint8_t *p, size_t n) {
  uint64_t h = 0;
  if (n) { h = 1469598103934665603ull; for (size_t i = 0; i < n; i++) h = (h ^ p[i]) * 1099511628211ull; h |= 1; }
  t_owner = h;
}
/* Wem die Bytes dieser Anfrage zugerechnet werden: 0 = Konto, 1 = Freigabe. */
static _Thread_local struct { size_t n; uint8_t id[128]; } t_tag[2];
void fw_tag_set(int32_t kind, const uint8_t *p, size_t n) {
  if (kind < 0 || kind > 1) return;
  t_tag[kind].n = n <= sizeof t_tag[kind].id ? n : 0;
  if (t_tag[kind].n) memcpy(t_tag[kind].id, p, n);
}
int64_t fw_tag_get(int32_t kind, uint8_t *out, size_t cap) {
  if (kind < 0 || kind > 1 || t_tag[kind].n > cap) return 0;
  if (t_tag[kind].n) memcpy(out, t_tag[kind].id, t_tag[kind].n);
  return (int64_t)t_tag[kind].n;
}

/* Aufrufe, die auf Fremdes warten: 0 = Netz, 1 = Render-Prozess. Nur `run` laufen gleichzeitig,
 * davon `own` je Konto; weitere stehen an, und das Konto mit den wenigsten laufenden kommt zuerst.
 * Wer wartet, belegt einen Worker. Deshalb sind auch die Plaetze samt Schlange begrenzt: so
 * bleiben immer Worker fuer andere Anfragen und andere Konten frei. */
static const struct { int run, own, room, own_room; } OUTSIDE[2] = {{48, 24, 256, 200}, {2, 2, 12, 6}};
typedef struct waiter { struct waiter *next; uint64_t owner; int running; pthread_cond_t go; } waiter_t;
static pthread_mutex_t g_outside_lock = PTHREAD_MUTEX_INITIALIZER;
static waiter_t *g_outside[2]; /* aelteste zuerst */
static atomic_int g_net_stop;
static _Thread_local waiter_t t_waiter[2];
static _Thread_local int t_refused;
static int running(uint32_t kind, uint64_t owner, int all) {
  int n = 0;
  for (waiter_t *w = g_outside[kind]; w; w = w->next) n += w->running && (all || w->owner == owner);
  return n;
}
static void outside_next(uint32_t kind) {
  while (running(kind, 0, 1) < OUTSIDE[kind].run) {
    waiter_t *best = NULL;
    int least = OUTSIDE[kind].own;
    for (waiter_t *w = g_outside[kind]; w; w = w->next) {
      int n = w->running ? least : running(kind, w->owner, 0);
      if (n < least) { least = n; best = w; }
    }
    if (!best) return;
    best->running = 1;
    pthread_cond_signal(&best->go);
  }
}
static void outside_drop(uint32_t kind, waiter_t *me) {
  for (waiter_t **p = &g_outside[kind]; *p; p = &(*p)->next)
    if (*p == me) { *p = me->next; break; }
  pthread_cond_destroy(&me->go);
}
/* 1 = darf laufen, danach auf demselben Thread fw_outside_leave; 0 = kein Platz oder Frist um. */
int32_t fw_outside_enter(uint32_t kind, int64_t wait_ms) {
  if (kind > 1) return 0;
  waiter_t *me = &t_waiter[kind];
  struct timespec end;
  clock_gettime(CLOCK_MONOTONIC, &end);
  if (wait_ms < 0) wait_ms = 0;
  end.tv_sec += wait_ms / 1000;
  end.tv_nsec += wait_ms % 1000 * 1000000;
  if (end.tv_nsec >= 1000000000) { end.tv_sec++; end.tv_nsec -= 1000000000; }
  pthread_mutex_lock(&g_outside_lock);
  int all = 0, own = 0;
  waiter_t **tail = &g_outside[kind];
  for (; *tail; tail = &(*tail)->next) { all++; own += (*tail)->owner == t_owner; }
  if (all >= OUTSIDE[kind].room || own >= OUTSIDE[kind].own_room) {
    t_refused = 1;
    pthread_mutex_unlock(&g_outside_lock);
    return 0;
  }
  me->next = NULL;
  me->owner = t_owner;
  me->running = 0;
  pthread_condattr_t a;
  pthread_condattr_init(&a);
  pthread_condattr_setclock(&a, CLOCK_MONOTONIC);
  pthread_cond_init(&me->go, &a);
  pthread_condattr_destroy(&a);
  *tail = me;
  outside_next(kind);
  while (!me->running && !atomic_load(&g_net_stop))
    if (pthread_cond_timedwait(&me->go, &g_outside_lock, &end) == ETIMEDOUT) break;
  int ok = me->running;
  if (!ok) { t_refused = 1; outside_drop(kind, me); }
  pthread_mutex_unlock(&g_outside_lock);
  return ok;
}
void fw_outside_leave(uint32_t kind) {
  if (kind > 1) return;
  pthread_mutex_lock(&g_outside_lock);
  outside_drop(kind, &t_waiter[kind]);
  outside_next(kind);
  pthread_mutex_unlock(&g_outside_lock);
}
/* Bekam die laufende Anfrage keinen Platz? */
int32_t fw_outside_refused(void) { return t_refused; }
static void outside_reset(void) { t_refused = 0; }
/* Mehr Verbindungen als die uebliche Vorgabe von 1024 Dateien. */
void fw_raise_files(int64_t want) {
  struct rlimit l;
  if (getrlimit(RLIMIT_NOFILE, &l) || l.rlim_cur >= (rlim_t)want) return;
  l.rlim_cur = l.rlim_max < (rlim_t)want ? l.rlim_max : (rlim_t)want;
  setrlimit(RLIMIT_NOFILE, &l);
}
void fw_unlock(void) { pthread_mutex_unlock(&g_lock); }

/* ---- SQLite ----
 * Threads teilen sich eine Verbindung. Fehlertext, Zeilenzahl und letzte ID gehoeren zum letzten
 * Aufruf auf ihr; sie werden deshalb noch unter ihrem Mutex fuer diesen Thread gemerkt. */
static _Thread_local char t_error[400];
static _Thread_local int64_t t_changes, t_last_id;
static sqlite3_mutex *db_enter(sqlite3 *db) {
  sqlite3_mutex *m = sqlite3_db_mutex(db);
  sqlite3_mutex_enter(m);
  return m;
}
static int db_leave(sqlite3 *db, sqlite3_mutex *m, int rc) {
  if (rc != SQLITE_OK && rc != SQLITE_ROW && rc != SQLITE_DONE) snprintf(t_error, sizeof t_error, "%s", sqlite3_errmsg(db));
  else if (rc != SQLITE_ROW) { t_changes = sqlite3_changes64(db); t_last_id = sqlite3_last_insert_rowid(db); }
  sqlite3_mutex_leave(m);
  return rc;
}
static char *dupz(const uint8_t *p, size_t n) {
  char *s = malloc(n + 1);
  if (!s) return NULL;
  if (n) memcpy(s, p, n);
  s[n] = 0;
  return s;
}
uint64_t fw_db_open(const uint8_t *path, size_t n) {
  pthread_once(&g_once, init_once);
  char *p = dupz(path, n);
  if (!p) return 0;
  sqlite3 *db = NULL;
  int rc = sqlite3_open_v2(p, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, NULL);
  free(p);
  if (rc != SQLITE_OK) { sqlite3_close_v2(db); return 0; }
  sqlite3_busy_timeout(db, 5000);
  /* 512 KB Seitencache je Datenbank statt der ueblichen 2 MB. */
  sqlite3_exec(db, "PRAGMA cache_size = -512", NULL, NULL, NULL);
  return (uint64_t)(uintptr_t)db;
}
void fw_db_close(uint64_t h) { sqlite3_close_v2((sqlite3 *)(uintptr_t)h); }
int32_t fw_db_script(uint64_t h, const uint8_t *sql, size_t n) {
  char *s = dupz(sql, n);
  if (!s) return -SQLITE_NOMEM;
  sqlite3 *db = (sqlite3 *)(uintptr_t)h;
  sqlite3_mutex *m = db_enter(db);
  int rc = db_leave(db, m, sqlite3_exec(db, s, NULL, NULL, NULL));
  free(s);
  return -rc;
}
/* Alle drei: vom letzten Aufruf dieses Threads. */
int64_t fw_db_changes(void) { return t_changes; }
int64_t fw_db_last_id(void) { return t_last_id; }
int64_t fw_db_errmsg(uint8_t *out, size_t cap) {
  size_t n = strlen(t_error);
  if (n > cap) n = cap;
  memcpy(out, t_error, n);
  return (int64_t)n;
}
uint64_t fw_stmt_prepare(uint64_t h, const uint8_t *sql, size_t n) {
  sqlite3_stmt *st = NULL;
  if (n > INT_MAX) return 0;
  sqlite3 *db = (sqlite3 *)(uintptr_t)h;
  sqlite3_mutex *m = db_enter(db);
  if (db_leave(db, m, sqlite3_prepare_v2(db, (const char *)sql, (int)n, &st, NULL)) != SQLITE_OK) return 0;
  return (uint64_t)(uintptr_t)st;
}
static int32_t bound(int rc) {
  if (rc != SQLITE_OK) snprintf(t_error, sizeof t_error, "%s", sqlite3_errstr(rc));
  return -rc;
}
int32_t fw_bind_null(uint64_t s, int32_t i) { return bound(sqlite3_bind_null((sqlite3_stmt *)(uintptr_t)s, i)); }
int32_t fw_bind_i64(uint64_t s, int32_t i, int64_t v) { return bound(sqlite3_bind_int64((sqlite3_stmt *)(uintptr_t)s, i, v)); }
int32_t fw_bind_f64(uint64_t s, int32_t i, double v) { return bound(sqlite3_bind_double((sqlite3_stmt *)(uintptr_t)s, i, v)); }
/* STATIC: der Blood-Aufrufer haelt den Puffer bis fw_stmt_finalize. Spart bei
 * 64-MB-Dokumenten eine vollstaendige Kopie. */
int32_t fw_bind_text(uint64_t s, int32_t i, const uint8_t *p, size_t n) {
  return bound(sqlite3_bind_text64((sqlite3_stmt *)(uintptr_t)s, i, n ? (const char *)p : "", n, SQLITE_STATIC, SQLITE_UTF8));
}
int32_t fw_stmt_step(uint64_t s) { /* 1 Zeile, 0 fertig, <0 Fehler */
  sqlite3 *db = sqlite3_db_handle((sqlite3_stmt *)(uintptr_t)s);
  sqlite3_mutex *m = db_enter(db);
  int rc = db_leave(db, m, sqlite3_step((sqlite3_stmt *)(uintptr_t)s));
  return rc == SQLITE_ROW ? 1 : rc == SQLITE_DONE ? 0 : -(rc & 0xff);
}
void fw_stmt_finalize(uint64_t s) { sqlite3_finalize((sqlite3_stmt *)(uintptr_t)s); }
int32_t fw_col_count(uint64_t s) { return sqlite3_column_count((sqlite3_stmt *)(uintptr_t)s); }
int32_t fw_col_type(uint64_t s, int32_t i) { return sqlite3_column_type((sqlite3_stmt *)(uintptr_t)s, i); }
int64_t fw_col_i64(uint64_t s, int32_t i) { return sqlite3_column_int64((sqlite3_stmt *)(uintptr_t)s, i); }
double fw_col_f64(uint64_t s, int32_t i) { return sqlite3_column_double((sqlite3_stmt *)(uintptr_t)s, i); }
int64_t fw_col_len(uint64_t s, int32_t i) { return sqlite3_column_bytes((sqlite3_stmt *)(uintptr_t)s, i); }
int64_t fw_col_copy(uint64_t s, int32_t i, uint8_t *out, size_t cap) {
  const void *p = sqlite3_column_blob((sqlite3_stmt *)(uintptr_t)s, i);
  size_t n = (size_t)sqlite3_column_bytes((sqlite3_stmt *)(uintptr_t)s, i);
  if (n > cap) return -1;
  if (n) memcpy(out, p, n);
  return (int64_t)n;
}

/* Einen Textwert stueckweise lesen: grosse Dokumente landen so direkt im
 * Antwortpuffer, statt erst ganz in SQLite und dann noch einmal in Blood. */
uint64_t fw_blob_open(uint64_t h, const uint8_t *table, size_t tn, const uint8_t *col, size_t cn, int64_t rowid) {
  char *t = dupz(table, tn), *c = dupz(col, cn);
  sqlite3_blob *b = NULL;
  sqlite3 *db = (sqlite3 *)(uintptr_t)h;
  sqlite3_mutex *m = db_enter(db);
  int rc = db_leave(db, m, t && c ? sqlite3_blob_open(db, "main", t, c, rowid, 0, &b) : SQLITE_NOMEM);
  free(t); free(c);
  return rc == SQLITE_OK ? (uint64_t)(uintptr_t)b : 0;
}
int64_t fw_blob_len(uint64_t b) { return sqlite3_blob_bytes((sqlite3_blob *)(uintptr_t)b); }
int32_t fw_blob_read(uint64_t b, int64_t at, uint8_t *out, size_t n) {
  if (at < 0 || at > INT_MAX || n > INT_MAX) return -SQLITE_RANGE;
  return bound(sqlite3_blob_read((sqlite3_blob *)(uintptr_t)b, out, (int)n, (int)at));
}
void fw_blob_close(uint64_t b) { sqlite3_blob_close((sqlite3_blob *)(uintptr_t)b); }

/* ---- Krypto ---- */
int32_t fw_random(uint8_t *out, size_t n) { return n <= INT_MAX && RAND_bytes(out, (int)n) == 1 ? 0 : -1; }
int32_t fw_sha256(const uint8_t *p, size_t n, uint8_t *out, size_t cap) {
  unsigned int len = 0;
  return cap == 32 && EVP_Digest(p, n, out, &len, EVP_sha256(), NULL) == 1 ? 0 : -1;
}
int32_t fw_scrypt(const uint8_t *pw, size_t pn, const uint8_t *salt, size_t sn, uint8_t *out, size_t on) {
  /* Parameter wie Node: N=16384, r=8, p=1. */
  return EVP_PBE_scrypt((const char *)pw, pn, salt, sn, 16384, 8, 1, 64ull << 20, out, on) == 1 ? 0 : -1;
}
int32_t fw_ct_eq(const uint8_t *a, size_t an, const uint8_t *b, size_t bn) {
  return an == bn && CRYPTO_memcmp(a, b, an) == 0;
}
/* AES-256-GCM, 12-Byte-IV, 16-Byte-Tag; out ist genauso lang wie in. */
int32_t fw_gcm(int32_t seal, const uint8_t *key, size_t kn, const uint8_t *iv, size_t ivn,
               const uint8_t *in, size_t n, uint8_t *tag, size_t tn, uint8_t *out, size_t on) {
  if (kn != 32 || ivn != 12 || tn != 16 || on != n || n > INT_MAX) return -1;
  EVP_CIPHER_CTX *c = EVP_CIPHER_CTX_new();
  if (!c) return -1;
  int l = 0, f = 0, ok = EVP_CipherInit_ex(c, EVP_aes_256_gcm(), NULL, key, iv, seal ? 1 : 0) == 1;
  if (ok && !seal) ok = EVP_CIPHER_CTX_ctrl(c, EVP_CTRL_GCM_SET_TAG, 16, tag) == 1;
  uint8_t tail[16];
  if (ok && n) ok = EVP_CipherUpdate(c, out, &l, in, (int)n) == 1;
  if (ok) ok = EVP_CipherFinal_ex(c, tail, &f) == 1;
  if (ok && seal) ok = EVP_CIPHER_CTX_ctrl(c, EVP_CTRL_GCM_GET_TAG, 16, tag) == 1;
  EVP_CIPHER_CTX_free(c);
  if (!ok && on) OPENSSL_cleanse(out, on);
  return ok ? 0 : -1;
}

/* RS256 (RSASSA-PKCS1-v1_5, SHA-256); n und e sind Big-Endian-Bytes aus dem JWK.
 * 1 gueltig, 0 Signatur falsch, -1 Schluessel unbrauchbar (auch unter 2048 Bit). */
int32_t fw_rs256(const uint8_t *n, size_t nn, const uint8_t *e, size_t en,
                 const uint8_t *msg, size_t mn, const uint8_t *sig, size_t sn) {
  if (!nn || nn > 2048 || !en || en > 8) return -1;
  int32_t out = -1;
  EVP_PKEY *key = NULL;
  EVP_PKEY_CTX *kc = NULL;
  EVP_MD_CTX *md = NULL;
  OSSL_PARAM *params = NULL;
  OSSL_PARAM_BLD *bld = OSSL_PARAM_BLD_new();
  BIGNUM *bn = BN_bin2bn(n, (int)nn, NULL), *be = BN_bin2bn(e, (int)en, NULL);
  if (bld && bn && be && OSSL_PARAM_BLD_push_BN(bld, OSSL_PKEY_PARAM_RSA_N, bn) == 1 &&
      OSSL_PARAM_BLD_push_BN(bld, OSSL_PKEY_PARAM_RSA_E, be) == 1 &&
      (params = OSSL_PARAM_BLD_to_param(bld)) && (kc = EVP_PKEY_CTX_new_from_name(NULL, "RSA", NULL)) &&
      EVP_PKEY_fromdata_init(kc) == 1 && EVP_PKEY_fromdata(kc, &key, EVP_PKEY_PUBLIC_KEY, params) == 1 &&
      EVP_PKEY_get_bits(key) >= 2048 && (md = EVP_MD_CTX_new()) &&
      EVP_DigestVerifyInit(md, NULL, EVP_sha256(), NULL, key) == 1)
    out = EVP_DigestVerify(md, sig, sn, msg, mn) == 1;
  EVP_MD_CTX_free(md);
  EVP_PKEY_free(key);
  EVP_PKEY_CTX_free(kc);
  OSSL_PARAM_free(params);
  OSSL_PARAM_BLD_free(bld);
  BN_free(bn);
  BN_free(be);
  return out;
}

/* ---- HTTP/SMTP-Client (libcurl) ---- */
typedef struct {
  CURL *c;
  struct curl_slist *hdr, *rcpt, *resolve;
  uint8_t *body, *head;
  size_t bn, bcap, hn, hcap, limit;
  const uint8_t *up;
  size_t un, uoff;
  int over;
} req_t;
#define R(h) ((req_t *)(uintptr_t)(h))
static int grow(uint8_t **p, size_t *cap, size_t need) {
  if (need <= *cap) return 1;
  size_t c = *cap ? *cap : 4096;
  while (c < need) c *= 2;
  uint8_t *q = realloc(*p, c);
  if (!q) return 0;
  *p = q; *cap = c;
  return 1;
}
/* Beim Herunterfahren: laufende Abrufe brechen binnen etwa einer Sekunde ab, wartende sofort. */
void fw_net_stop(void) {
  pthread_mutex_lock(&g_outside_lock);
  atomic_store(&g_net_stop, 1);
  for (int k = 0; k < 2; k++) for (waiter_t *w = g_outside[k]; w; w = w->next) pthread_cond_signal(&w->go);
  pthread_mutex_unlock(&g_outside_lock);
}
static int on_progress(void *u, curl_off_t a, curl_off_t b, curl_off_t c, curl_off_t d) {
  (void)u; (void)a; (void)b; (void)c; (void)d;
  return atomic_load(&g_net_stop);
}
static size_t on_body(char *d, size_t s, size_t m, void *u) {
  req_t *r = u; size_t n = s * m;
  curl_off_t declared = -1;
  if (!r->bn && curl_easy_getinfo(r->c, CURLINFO_CONTENT_LENGTH_DOWNLOAD_T, &declared) == CURLE_OK &&
      declared > 0 && (uint64_t)declared > r->limit) { r->over = 1; return 0; }
  if (n > r->limit - r->bn) { r->over = 1; return 0; }
  if (!grow(&r->body, &r->bcap, r->bn + n)) return 0;
  memcpy(r->body + r->bn, d, n); r->bn += n;
  return n;
}
static size_t on_head(char *d, size_t s, size_t m, void *u) {
  req_t *r = u; size_t n = s * m;
  if (n >= 5 && !memcmp(d, "HTTP/", 5)) r->hn = 0; /* nur der letzte Kopf zaehlt */
  if (r->hn + n > 262144 || !grow(&r->head, &r->hcap, r->hn + n)) return 0;
  memcpy(r->head + r->hn, d, n); r->hn += n;
  return n;
}
static size_t on_read(char *d, size_t s, size_t m, void *u) {
  req_t *r = u; size_t n = s * m, left = r->un - r->uoff;
  if (n > left) n = left;
  if (n) memcpy(d, r->up + r->uoff, n);
  r->uoff += n;
  return n;
}
uint64_t fw_req_new(const uint8_t *url, size_t n, int64_t timeout_ms, uint64_t limit) {
  pthread_once(&g_once, init_once);
  req_t *r = calloc(1, sizeof *r);
  char *u = dupz(url, n);
  if (!r || !u || !(r->c = curl_easy_init())) { free(u); free(r); return 0; }
  r->limit = limit;
  curl_easy_setopt(r->c, CURLOPT_URL, u);
  free(u);
  curl_easy_setopt(r->c, CURLOPT_PROTOCOLS_STR, "http,https,smtp,smtps");
  curl_easy_setopt(r->c, CURLOPT_FOLLOWLOCATION, 0L);
  curl_easy_setopt(r->c, CURLOPT_NOSIGNAL, 1L);
  /* Kein Proxy aus der Umgebung: der wuerde selbst aufloesen und req_resolve aushebeln. */
  curl_easy_setopt(r->c, CURLOPT_PROXY, "");
  curl_easy_setopt(r->c, CURLOPT_ACCEPT_ENCODING, "");
  curl_easy_setopt(r->c, CURLOPT_TIMEOUT_MS, (long)timeout_ms);
  curl_easy_setopt(r->c, CURLOPT_CONNECTTIMEOUT_MS, (long)(timeout_ms > 0 && timeout_ms < 12000 ? timeout_ms : 12000));
  curl_easy_setopt(r->c, CURLOPT_WRITEFUNCTION, on_body);
  curl_easy_setopt(r->c, CURLOPT_WRITEDATA, r);
  curl_easy_setopt(r->c, CURLOPT_HEADERFUNCTION, on_head);
  curl_easy_setopt(r->c, CURLOPT_HEADERDATA, r);
  curl_easy_setopt(r->c, CURLOPT_XFERINFOFUNCTION, on_progress);
  curl_easy_setopt(r->c, CURLOPT_NOPROGRESS, 0L);
  return (uint64_t)(uintptr_t)r;
}
static int add(struct curl_slist **l, const uint8_t *p, size_t n) {
  if (memchr(p, '\r', n) || memchr(p, '\n', n) || memchr(p, 0, n)) return -1;
  char *s = dupz(p, n);
  struct curl_slist *q = s ? curl_slist_append(*l, s) : NULL;
  free(s);
  if (!q) return -1;
  *l = q;
  return 0;
}
int32_t fw_req_header(uint64_t h, const uint8_t *p, size_t n) { return add(&R(h)->hdr, p, n); }
/* "host:port:adresse" - bindet die zuvor gepruefte IP (gegen DNS-Rebinding). */
int32_t fw_req_resolve(uint64_t h, const uint8_t *p, size_t n) {
  /* '-' und '+' am Anfang sind fuer curl Befehle, kein Name. */
  return n && (*p == '-' || *p == '+') ? -1 : add(&R(h)->resolve, p, n);
}
int32_t fw_req_rcpt(uint64_t h, const uint8_t *p, size_t n) { return add(&R(h)->rcpt, p, n); }
int32_t fw_req_smtp(uint64_t h, const uint8_t *from, size_t fn, const uint8_t *user, size_t un, const uint8_t *pw, size_t pn) {
  char *f = dupz(from, fn), *u = dupz(user, un), *p = dupz(pw, pn);
  int ok = f && u && p;
  if (ok) {
    curl_easy_setopt(R(h)->c, CURLOPT_MAIL_FROM, f);
    curl_easy_setopt(R(h)->c, CURLOPT_USERNAME, u);
    curl_easy_setopt(R(h)->c, CURLOPT_PASSWORD, p);
    curl_easy_setopt(R(h)->c, CURLOPT_USE_SSL, (long)CURLUSESSL_ALL);
  }
  if (p) OPENSSL_cleanse(p, pn);
  free(f); free(u); free(p);
  return ok ? 0 : -1;
}
/* Blockiert; body muss bis zur Rueckkehr leben. 0 ok, -CURLcode, -1000 zu gross. */
int32_t fw_req_run(uint64_t h, const uint8_t *method, size_t mn, const uint8_t *body, size_t bn) {
  req_t *r = R(h);
  char *m = dupz(method, mn);
  if (!m) return -27;
  if (r->hdr) curl_easy_setopt(r->c, CURLOPT_HTTPHEADER, r->hdr);
  if (r->resolve) curl_easy_setopt(r->c, CURLOPT_RESOLVE, r->resolve);
  if (r->rcpt) {
    r->up = body; r->un = bn;
    curl_easy_setopt(r->c, CURLOPT_MAIL_RCPT, r->rcpt);
    curl_easy_setopt(r->c, CURLOPT_UPLOAD, 1L);
    curl_easy_setopt(r->c, CURLOPT_READFUNCTION, on_read);
    curl_easy_setopt(r->c, CURLOPT_READDATA, r);
  } else if (!strcmp(m, "HEAD")) {
    curl_easy_setopt(r->c, CURLOPT_NOBODY, 1L);
  } else {
    if (bn || !strcmp(m, "POST") || !strcmp(m, "PUT")) {
      curl_easy_setopt(r->c, CURLOPT_POSTFIELDSIZE_LARGE, (curl_off_t)bn);
      curl_easy_setopt(r->c, CURLOPT_POSTFIELDS, bn ? (const char *)body : "");
    }
    curl_easy_setopt(r->c, CURLOPT_CUSTOMREQUEST, m);
  }
  int rc = curl_easy_perform(r->c);
  free(m);
  return r->over ? -1000 : -rc;
}
int32_t fw_req_status(uint64_t h) { long s = 0; curl_easy_getinfo(R(h)->c, CURLINFO_RESPONSE_CODE, &s); return (int32_t)s; }
int64_t fw_req_body_len(uint64_t h) { return (int64_t)R(h)->bn; }
int64_t fw_req_head_len(uint64_t h) { return (int64_t)R(h)->hn; }
int32_t fw_req_body(uint64_t h, uint8_t *out, size_t cap) { if (cap < R(h)->bn) return -1; if (R(h)->bn) memcpy(out, R(h)->body, R(h)->bn); return 0; }
int32_t fw_req_head(uint64_t h, uint8_t *out, size_t cap) { if (cap < R(h)->hn) return -1; if (R(h)->hn) memcpy(out, R(h)->head, R(h)->hn); return 0; }
void fw_req_free(uint64_t h) {
  req_t *r = R(h);
  curl_easy_cleanup(r->c);
  /* Kopfzeilen tragen Bearer-Schluessel. */
  for (struct curl_slist *l = r->hdr; l; l = l->next) OPENSSL_cleanse(l->data, strlen(l->data));
  curl_slist_free_all(r->hdr); curl_slist_free_all(r->rcpt); curl_slist_free_all(r->resolve);
  free(r->body); free(r->head); free(r);
}
int32_t fw_chmod(const uint8_t *path, size_t n, uint32_t mode) {
  char *p = dupz(path, n);
  int rc = p ? chmod(p, mode) : -1;
  free(p);
  return rc;
}

/* Fuer normale Nutzer freie Bytes, -1 bei Fehler. */
int64_t fw_disk_free(const uint8_t *path, size_t n) {
  char *p = dupz(path, n);
  struct statvfs v;
  int rc = p ? statvfs(p, &v) : -1;
  free(p);
  return rc ? -1 : (int64_t)((uint64_t)v.f_bavail * v.f_frsize);
}

/* Alle Adressen von host, durch Zeilenumbruch getrennt. >=0 Laenge, -1 nicht
 * aufloesbar, -2 nur voruebergehend (EAI_AGAIN), -3 Puffer zu klein. */
int64_t fw_resolve(const uint8_t *host, size_t n, uint8_t *out, size_t cap) {
  char *h = dupz(host, n), ip[INET6_ADDRSTRLEN];
  struct addrinfo hint = {.ai_socktype = SOCK_STREAM}, *res = NULL;
  int rc = h ? getaddrinfo(h, NULL, &hint, &res) : EAI_MEMORY;
  free(h);
  if (rc) return rc == EAI_AGAIN ? -2 : -1;
  size_t used = 0;
  for (struct addrinfo *a = res; a; a = a->ai_next) {
    const void *src = a->ai_family == AF_INET ? (const void *)&((struct sockaddr_in *)a->ai_addr)->sin_addr
                                              : (const void *)&((struct sockaddr_in6 *)a->ai_addr)->sin6_addr;
    if (!inet_ntop(a->ai_family, src, ip, sizeof ip)) continue;
    size_t l = strlen(ip);
    if (used + l + 1 > cap) { freeaddrinfo(res); return -3; }
    memcpy(out + used, ip, l);
    out[used + l] = '\n';
    used += l + 1;
  }
  freeaddrinfo(res);
  return (int64_t)used;
}

/* ---- Werkzeuge: gc, backup, restore ----
 * Rueckgabe < 0 ist -errno, damit die Meldungen denen von Node entsprechen.
 * Pfade mit NUL werden abgelehnt: abgeschnitten traefen sie eine andere Datei. */
static char *cpath(const uint8_t *p, size_t n) { return memchr(p, 0, n) ? NULL : dupz(p, n); }
#define NEG(rc) ((rc) < 0 ? -(int64_t)errno : 0)

int32_t fw_fs_exists(const uint8_t *path, size_t n) {
  char *p = n ? cpath(path, n) : NULL;
  int yes = p && access(p, F_OK) == 0;
  free(p);
  return yes;
}
/* PID eines anderen Prozesses, der die SQLite-Datei offen haelt, sonst 0. Fragt nur die Sperren
 * ab, die SQLite selbst setzt (im WAL-Betrieb dauerhaft); an der Datei aendert sich nichts. */
int64_t fw_db_holder(const uint8_t *path, size_t n) {
  char *p = n ? cpath(path, n) : NULL;
  int fd = p ? open(p, O_RDWR | O_CLOEXEC) : -1;
  free(p);
  if (fd < 0) return 0;
  struct flock l = {.l_type = F_WRLCK, .l_whence = SEEK_SET, .l_start = 0x40000000, .l_len = 512};
  int64_t pid = fcntl(fd, F_GETLK, &l) == 0 && l.l_type != F_UNLCK ? (l.l_pid > 0 ? l.l_pid : -1) : 0;
  close(fd);
  return pid;
}
/* op: 0 unlink, 1 rmdir, 2 mkdir, 3 fsync */
int64_t fw_fs_op(int32_t op, const uint8_t *path, size_t n) {
  char *p = cpath(path, n);
  if (!p) return -EINVAL;
  int64_t rc = -EINVAL;
  if (op == 0) rc = NEG(unlink(p));
  else if (op == 1) rc = NEG(rmdir(p));
  else if (op == 2) rc = NEG(mkdir(p, 0777));
  else if (op == 3) {
    int fd = open(p, O_RDWR | O_CLOEXEC);
    rc = NEG(fd);
    if (fd >= 0) { rc = NEG(fsync(fd)); if (close(fd) && !rc) rc = -errno; }
  }
  free(p);
  return rc;
}
int64_t fw_fs_rename(const uint8_t *from, size_t fn, const uint8_t *to, size_t tn) {
  char *a = cpath(from, fn), *b = cpath(to, tn);
  int64_t rc = a && b ? NEG(rename(a, b)) : -EINVAL;
  free(a); free(b);
  return rc;
}
/* what: 0 Groesse, 1 ist Verzeichnis (0/1), 2 freie Bytes des Dateisystems, 3 Aenderungszeit in ns,
 * 4 ist gewoehnliche Datei (0/1) */
int64_t fw_fs_info(int32_t what, const uint8_t *path, size_t n) {
  char *p = cpath(path, n);
  if (!p) return -EINVAL;
  int64_t rc;
  if (what == 2) {
    struct statfs s;
    rc = NEG(statfs(p, &s));
    if (!rc && __builtin_mul_overflow((int64_t)s.f_bavail, (int64_t)s.f_bsize, &rc)) rc = INT64_MAX;
  } else {
    struct stat s;
    rc = NEG(stat(p, &s));
    if (!rc) rc = what == 1 ? S_ISDIR(s.st_mode) : what == 4 ? S_ISREG(s.st_mode)
               : what == 3 ? (int64_t)s.st_mtim.tv_sec * 1000000000 + s.st_mtim.tv_nsec : (int64_t)s.st_size;
  }
  free(p);
  return rc;
}
static int open_file(const uint8_t *path, size_t n) {
  char *p = cpath(path, n);
  int fd = p ? open(p, O_RDONLY | O_CLOEXEC | O_NONBLOCK) : -1;
  free(p);
  return fd;
}
/* Hoechstens cap Bytes ab at; -1, wenn die Datei fehlt oder nicht mehr die mit size und mtime ist. */
int64_t fw_fs_chunk(const uint8_t *path, size_t n, int64_t size, int64_t mtime, int64_t at, uint8_t *out, size_t cap) {
  int fd = open_file(path, n);
  if (fd < 0) return -1;
  struct stat s;
  int64_t got = -1;
  if (!fstat(fd, &s) && s.st_size == size && (int64_t)s.st_mtim.tv_sec * 1000000000 + s.st_mtim.tv_nsec == mtime) got = pread(fd, out, cap, at);
  close(fd);
  return got;
}
int32_t fw_fs_sha256(const uint8_t *path, size_t n, uint8_t *out, size_t cap) {
  int fd = open_file(path, n);
  uint8_t *buf = malloc(1 << 16);
  EVP_MD_CTX *c = EVP_MD_CTX_new();
  ssize_t got = -1;
  if (fd >= 0 && buf && c && cap == 32 && EVP_DigestInit_ex(c, EVP_sha256(), NULL) == 1)
    while ((got = read(fd, buf, 1 << 16)) > 0 && EVP_DigestUpdate(c, buf, (size_t)got) == 1) {}
  int ok = got == 0 && EVP_DigestFinal_ex(c, out, NULL) == 1;
  EVP_MD_CTX_free(c);
  free(buf);
  if (fd >= 0) close(fd);
  return ok ? 0 : -1;
}
static int64_t write_all(int fd, const uint8_t *p, size_t n) {
  while (n) {
    ssize_t w = write(fd, p, n);
    if (w < 0) { if (errno == EINTR) continue; return -errno; }
    p += w; n -= (size_t)w;
  }
  return 0;
}
int64_t fw_fs_write(const uint8_t *path, size_t n, const uint8_t *data, size_t dn) {
  char *p = cpath(path, n);
  if (!p) return -EINVAL;
  int fd = open(p, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0666);
  int64_t rc = NEG(fd);
  free(p);
  if (fd < 0) return rc;
  rc = write_all(fd, data, dn);
  if (close(fd) && !rc) rc = -errno;
  return rc;
}
/* Wie uv_fs_copyfile: Rechte der Quelle, bei Fehlern kein halbes Ziel. */
int64_t fw_fs_copy(const uint8_t *from, size_t fn, const uint8_t *to, size_t tn) {
  enum { BUF = 1 << 20 };
  char *a = cpath(from, fn), *b = cpath(to, tn);
  uint8_t *buf = malloc(BUF);
  int in = -1, out = -1;
  struct stat s, d;
  int64_t rc = a && b ? (buf ? 0 : -ENOMEM) : -EINVAL;
  if (!rc) { in = open(a, O_RDONLY | O_CLOEXEC); rc = NEG(in); }
  if (!rc) rc = NEG(fstat(in, &s));
  if (!rc) { out = open(b, O_WRONLY | O_CREAT | O_CLOEXEC, s.st_mode & 0777); rc = NEG(out); }
  if (!rc) {
    int mine = 0;
    rc = NEG(fstat(out, &d));
    if (!rc && s.st_dev == d.st_dev && s.st_ino == d.st_ino) goto done; /* dieselbe Datei */
    mine = !rc;
    if (!rc) rc = NEG(ftruncate(out, 0));
    if (!rc && fchmod(out, s.st_mode & 0777) && errno != EPERM) rc = -errno; /* CIFS: EPERM */
    while (!rc) {
      ssize_t r = read(in, buf, BUF);
      if (r < 0) { if (errno == EINTR) continue; rc = -errno; break; }
      if (!r) break;
      rc = write_all(out, buf, (size_t)r);
    }
    if (close(out) && !rc) rc = -errno;
    out = -1;
    if (rc && mine) unlink(b);
  }
done:
  if (in >= 0) close(in);
  if (out >= 0) close(out);
  free(buf); free(a); free(b);
  return rc;
}
/* Liest hoechstens cap Bytes vom Anfang; Rueckgabe ist die gelesene Laenge. */
int64_t fw_fs_head(const uint8_t *path, size_t n, uint8_t *out, size_t cap) {
  char *p = cpath(path, n);
  int fd = p ? open(p, O_RDONLY | O_CLOEXEC) : -1;
  int64_t rc = p ? NEG(fd) : -EINVAL;
  free(p);
  if (fd < 0) return rc;
  ssize_t r = pread(fd, out, cap, 0);
  rc = r < 0 ? -errno : r;
  close(fd);
  return rc;
}
static int rm_entry(const char *p, const struct stat *s, int kind, struct FTW *f) {
  (void)s; (void)f;
  if (kind == FTW_DNR && rmdir(p) == 0) return 0;
  if (kind == FTW_DNR) { errno = EACCES; return -1; }
  return remove(p) && errno != ENOENT ? -1 : 0;
}
/* Baum loeschen, ohne symbolischen Links zu folgen. Fehlt er, ist das kein Fehler. */
int64_t fw_fs_rm_tree(const uint8_t *path, size_t n) {
  char *p = n ? cpath(path, n) : NULL;
  if (!p) return -EINVAL;
  errno = 0;
  int64_t rc = nftw(p, rm_entry, 32, FTW_DEPTH | FTW_PHYS) ? -(int64_t)(errno ? errno : EIO) : 0;
  free(p);
  return rc == -ENOENT ? 0 : rc;
}

/* Verzeichnisinhalt, bytweise sortiert wie in Node: je Eintrag Art ('d', 'f',
 * 'o') + Name + NUL. Liefert einen Puffer-Handle oder -errno. */
typedef struct { uint8_t *p; size_t n, cap; } fw_buf;
static int by_name(const void *a, const void *b) { return strcmp(*(char *const *)a + 1, *(char *const *)b + 1); }
int64_t fw_fs_list(const uint8_t *path, size_t n) {
  char *p = cpath(path, n);
  if (!p) return -EINVAL;
  DIR *d = opendir(p);
  free(p);
  if (!d) return -errno;
  char **names = NULL;
  size_t count = 0, cap = 0;
  int64_t rc = 0;
  for (;;) {
    errno = 0;
    struct dirent *e = readdir(d);
    if (!e) { rc = -errno; break; }
    if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
    char kind = e->d_type == DT_DIR ? 'd' : e->d_type == DT_REG ? 'f' : 'o';
    if (e->d_type == DT_UNKNOWN) {
      struct stat s;
      if (fstatat(dirfd(d), e->d_name, &s, AT_SYMLINK_NOFOLLOW)) { rc = -errno; break; }
      kind = S_ISDIR(s.st_mode) ? 'd' : S_ISREG(s.st_mode) ? 'f' : 'o';
    }
    if (count == cap) {
      size_t c = cap ? cap * 2 : 64;
      char **q = realloc(names, c * sizeof *q);
      if (!q) { rc = -ENOMEM; break; }
      names = q; cap = c;
    }
    char *s = malloc(strlen(e->d_name) + 2);
    if (!s) { rc = -ENOMEM; break; }
    s[0] = kind;
    strcpy(s + 1, e->d_name);
    names[count++] = s;
  }
  closedir(d);
  fw_buf *b = rc ? NULL : calloc(1, sizeof *b);
  if (!rc && !b) rc = -ENOMEM;
  if (b && count) qsort(names, count, sizeof *names, by_name);
  for (size_t i = 0; i < count; i++) {
    size_t l = strlen(names[i]) + 1;
    if (!rc && !grow(&b->p, &b->cap, b->n + l)) rc = -ENOMEM;
    if (!rc) { memcpy(b->p + b->n, names[i], l); b->n += l; }
    free(names[i]);
  }
  free(names);
  if (rc) { if (b) free(b->p); free(b); return rc; }
  return (int64_t)(uintptr_t)b;
}
int64_t fw_buf_len(uint64_t h) { return (int64_t)((fw_buf *)(uintptr_t)h)->n; }
int32_t fw_buf_take(uint64_t h, uint8_t *out, size_t cap) { /* kopiert und gibt frei */
  fw_buf *b = (fw_buf *)(uintptr_t)h;
  int32_t rc = cap < b->n ? -1 : 0;
  if (!rc && b->n) memcpy(out, b->p, b->n);
  free(b->p); free(b);
  return rc;
}

/* "ENOENT: no such file or directory" in libuvs Wortlaut. */
int64_t fw_errno_text(int32_t e, uint8_t *out, size_t cap) {
  static const struct { int e; const char *code, *text; } T[] = {
    {EPERM, "EPERM", "operation not permitted"}, {ENOENT, "ENOENT", "no such file or directory"},
    {EIO, "EIO", "i/o error"}, {EACCES, "EACCES", "permission denied"},
    {EBUSY, "EBUSY", "resource busy or locked"}, {EEXIST, "EEXIST", "file already exists"},
    {EXDEV, "EXDEV", "cross-device link not permitted"}, {ENOTDIR, "ENOTDIR", "not a directory"},
    {EISDIR, "EISDIR", "illegal operation on a directory"}, {EINVAL, "EINVAL", "invalid argument"},
    {ENFILE, "ENFILE", "file table overflow"}, {EMFILE, "EMFILE", "too many open files"},
    {ETXTBSY, "ETXTBSY", "text file is busy"}, {EFBIG, "EFBIG", "file too large"},
    {ENOSPC, "ENOSPC", "no space left on device"}, {EROFS, "EROFS", "read-only file system"},
    {EMLINK, "EMLINK", "too many links"}, {ENAMETOOLONG, "ENAMETOOLONG", "name too long"},
    {ENOTEMPTY, "ENOTEMPTY", "directory not empty"}, {ELOOP, "ELOOP", "too many symbolic links encountered"},
    {ENOMEM, "ENOMEM", "not enough memory"}, {ETIMEDOUT, "ETIMEDOUT", "connection timed out"},
    {EHOSTDOWN, "EHOSTDOWN", "host is down"}, {EHOSTUNREACH, "EHOSTUNREACH", "host is unreachable"},
    {ENOTCONN, "ENOTCONN", "socket is not connected"}, {ESTALE, "ESTALE", "stale file handle"},
    {EDQUOT, "EDQUOT", "disk quota exceeded"}, {ENODEV, "ENODEV", "no such device"},
  };
  int l = -1;
  for (size_t i = 0; i < sizeof T / sizeof *T && l < 0; i++)
    if (T[i].e == e) l = snprintf((char *)out, cap, "%s: %s", T[i].code, T[i].text);
  if (l < 0) l = snprintf((char *)out, cap, "E%d: %s", e, strerror(e));
  return l < 0 ? 0 : (size_t)l < cap ? l : (int64_t)cap - 1;
}
int64_t fw_cwd(uint8_t *out, size_t cap) { return getcwd((char *)out, cap) ? (int64_t)strlen((char *)out) : -errno; }
int64_t fw_pid(void) { return getpid(); }

/* Oeffnet ohne jede Nebenwirkung (kein PRAGMA, kein Schema). Der Handle kommt
 * auch bei Fehlern zurueck, damit fw_db_errmsg den Grund nennt: erst
 * fw_db_errcode pruefen, in jedem Fall fw_db_close. 0 nur ohne Speicher.
 * mode: 0 nur lesen, 1 lesen und schreiben, bei Bedarf anlegen. */
uint64_t fw_db_open_file(const uint8_t *path, size_t n, int32_t mode) {
  char *p = cpath(path, n);
  if (!p) return 0;
  sqlite3 *db = NULL;
  int flags = mode ? SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE : SQLITE_OPEN_READONLY;
  if (sqlite3_open_v2(p, &db, flags | SQLITE_OPEN_FULLMUTEX, NULL) == SQLITE_OK) sqlite3_busy_timeout(db, 5000);
  else if (db) snprintf(t_error, sizeof t_error, "%s", sqlite3_errmsg(db));
  free(p);
  return (uint64_t)(uintptr_t)db;
}
int32_t fw_db_errcode(uint64_t h) { return sqlite3_errcode((sqlite3 *)(uintptr_t)h); }
/* Online-Backup der Hauptdatenbank nach dest. 0 oder Laenge der Fehlermeldung
 * in err. Ist die Quelle belegt, hoechstens eine Minute lang erneut versuchen. */
int64_t fw_db_backup(uint64_t h, const uint8_t *dest, size_t n, uint8_t *err, size_t cap) {
  sqlite3 *src = (sqlite3 *)(uintptr_t)h, *dst = NULL;
  char *p = cpath(dest, n);
  int rc = p ? sqlite3_open_v2(p, &dst, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, NULL) : SQLITE_CANTOPEN;
  free(p);
  sqlite3_backup *b = rc == SQLITE_OK ? sqlite3_backup_init(dst, "main", src, "main") : NULL;
  if (b) {
    for (int tries = 0;; tries++) {
      rc = sqlite3_backup_step(b, -1);
      if ((rc != SQLITE_BUSY && rc != SQLITE_LOCKED) || tries >= 600) break;
      sqlite3_sleep(100);
    }
    int end = sqlite3_backup_finish(b);
    rc = rc == SQLITE_DONE ? end : rc;
  } else if (rc == SQLITE_OK) rc = sqlite3_errcode(dst);
  int64_t len = 0;
  if (rc != SQLITE_OK) {
    const char *m = dst && sqlite3_errcode(dst) != SQLITE_OK ? sqlite3_errmsg(dst) : sqlite3_errstr(rc);
    len = (int64_t)strlen(m);
    if ((size_t)len > cap) len = (int64_t)cap;
    memcpy(err, m, (size_t)len);
    if (!len) len = -1;
  }
  if (sqlite3_close(dst) != SQLITE_OK && !len) len = -1;
  return len;
}
/* Nummer des letzten abgeschlossenen Eintrags im WAL. Eintraege mit anderem Salt
 * als im Kopf sind Reste eines frueheren Durchlaufs - stimmt schon der erste
 * nicht, ist der Kopf beschaedigt. */
static uint32_t be32(const uint8_t *p) { return (uint32_t)p[0] << 24 | (uint32_t)p[1] << 16 | (uint32_t)p[2] << 8 | p[3]; }
int64_t fw_wal_committed(const uint8_t *path, size_t n) {
  char *p = cpath(path, n);
  int fd = p ? open(p, O_RDONLY | O_CLOEXEC) : -1;
  int64_t rc = p ? NEG(fd) : -EINVAL;
  free(p);
  if (fd < 0) return rc;
  uint8_t head[48], f[16];
  struct stat s;
  if (fstat(fd, &s)) { rc = -errno; goto out; }
  if (s.st_size <= 32) goto out;
  memset(head, 0, sizeof head);
  ssize_t got = pread(fd, head, sizeof head, 0);
  if (got < 32) { rc = got < 0 ? -errno : -EIO; goto out; }
  int64_t frame = (int64_t)be32(head + 8) + 24;
  rc = got == 48 && !memcmp(head + 40, head + 16, 8) ? 0 : 1;
  for (int64_t i = 1, at = 32; at + frame <= s.st_size; i++, at += frame) {
    if (pread(fd, f, sizeof f, at) != sizeof f) { rc = -EIO; break; }
    if (!memcmp(f + 8, head + 16, 8) && be32(f + 4)) rc = i;
  }
out:
  close(fd);
  return rc;
}

/* ---- Gestreamte Antworten ----
 * Ein eigener Thread treibt alle laufenden Uebertragungen mit curl_multi und
 * entsteht erst mit dem ersten Stream. Neuigkeiten meldet er ueber ein eventfd, das der Reactor mitbeobachtet;
 * kein Aufruf aus dem Reactor wartet auf das Netz.
 *
 * Ein Stream ist nur ueber seine Nummer erreichbar. Er wird freigegeben, wenn der
 * Reactor (oder das Aufraeumen) ihn verworfen hat, die Uebertragung beendet und das
 * Ende abgeholt ist (fw_stream_settle). */
#define ST_WINDOW 65536       /* Puffer je Stream; darueber wird der Upstream angehalten */
#define ST_ERROR_MAX 65536    /* so viel von einer Fehlerantwort wird gelesen */
#define ST_MAX 256            /* gleichzeitige Streams */
#define ST_UNCLAIMED_MS 30000 /* Client weg, bevor der Reactor den Stream uebernahm */
#define ST_IDLE_S 300L        /* wie headersTimeout/bodyTimeout von fetch in Node */
typedef struct stream {
  struct stream *next;
  uint64_t id;
  int64_t born;
  uint64_t owner;
  req_t *r;
  uint8_t *up; /* eigener Anfragekoerper */
  size_t upn;
  uint8_t *head, *tag;
  size_t headn, tagn;
  uint8_t *buf; /* ungelesen: buf[off .. off+len] */
  size_t off, len, cap, limit;
  int64_t total; /* insgesamt empfangen */
  int collect; /* Antwort sammeln statt durchreichen */
  int claimed, dropped, start, running, ended, fetched, settled, paused, resume;
  int ready; /* 0 wartet, 1 Durchleitung offen, 2 fertige Antwort */
  int status, rc, truncated;
} stream_t;
static pthread_mutex_t st_lock = PTHREAD_MUTEX_INITIALIZER;
static stream_t *st_all;
static uint64_t st_next = 1;
static int st_count, st_fd = -1, st_thread_on, st_stop;
static CURLM *st_multi;
static pthread_t st_thread;

static int64_t mono_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}
static void st_signal(void) {
  uint64_t one = 1;
  if (st_fd >= 0 && write(st_fd, &one, sizeof one) < 0) { /* Zaehler voll: Signal steht schon an */ }
}
static stream_t *st_find(uint64_t id) {
  stream_t *s = st_all;
  while (s && s->id != id) s = s->next;
  return s;
}
static size_t st_on_body(char *d, size_t a, size_t b, void *u) {
  stream_t *s = u;
  size_t n = a * b;
  pthread_mutex_lock(&st_lock);
  if (s->dropped) { pthread_mutex_unlock(&st_lock); return 0; }
  if (s->ready == 1 && s->len && s->len + n > ST_WINDOW) {
    s->paused = 1;
    pthread_mutex_unlock(&st_lock);
    return CURL_WRITEFUNC_PAUSE;
  }
  if (s->ready != 1 && n > s->limit - s->len) { s->truncated = 1; pthread_mutex_unlock(&st_lock); return 0; }
  if (s->off) { memmove(s->buf, s->buf + s->off, s->len); s->off = 0; }
  if (!grow(&s->buf, &s->cap, s->len + n)) { pthread_mutex_unlock(&st_lock); return 0; }
  memcpy(s->buf + s->len, d, n);
  s->len += n;
  s->total += (int64_t)n;
  if (s->ready == 1) st_signal();
  pthread_mutex_unlock(&st_lock);
  return n;
}
static size_t st_on_head(char *d, size_t a, size_t b, void *u) {
  stream_t *s = u;
  size_t n = a * b;
  if ((n == 2 && d[0] == '\r') || (n == 1 && d[0] == '\n')) {
    long code = 0;
    curl_easy_getinfo(s->r->c, CURLINFO_RESPONSE_CODE, &code);
    if (code >= 200) {
      pthread_mutex_lock(&st_lock);
      s->status = (int)code;
      if (!s->collect && code < 300) { s->ready = 1; st_signal(); }
      pthread_mutex_unlock(&st_lock);
    }
  }
  return n;
}
static void st_free(stream_t *s) {
  if (s->r) fw_req_free((uint64_t)(uintptr_t)s->r);
  free(s->up); free(s->head); free(s->tag); free(s->buf);
  free(s);
}
/* Unter st_lock: verwirft Liegengebliebenes und gibt Erledigtes frei. */
static int st_sweep(int64_t now) {
  int unclaimed = 0;
  for (stream_t **p = &st_all; *p;) {
    stream_t *s = *p;
    if (!s->claimed && !s->dropped) {
      if (now - s->born > ST_UNCLAIMED_MS) s->dropped = 1; else unclaimed = 1;
    }
    if (s->dropped && (s->running || s->start)) {
      if (s->running) curl_multi_remove_handle(st_multi, s->r->c);
      s->running = s->start = 0;
      s->rc = -CURLE_ABORTED_BY_CALLBACK;
      s->ended = 1;
      st_signal();
    }
    if (s->dropped && (!s->ended || s->settled)) {
      *p = s->next;
      st_count--;
      st_free(s);
      continue;
    }
    if (s->start) {
      s->start = 0;
      if (curl_multi_add_handle(st_multi, s->r->c) == CURLM_OK) s->running = 1;
      else { s->rc = -CURLE_FAILED_INIT; s->ended = 1; st_signal(); }
    }
    p = &s->next;
  }
  return unclaimed;
}
static void *st_main(void *unused) {
  (void)unused;
  for (;;) {
    int n = 0;
    pthread_mutex_lock(&st_lock);
    int unclaimed = st_sweep(mono_ms()), stop = st_stop;
    pthread_mutex_unlock(&st_lock);
    if (stop) return NULL;
    /* Ausserhalb der Sperre: curl_easy_pause ruft st_on_body auf. Streams entfernt
     * nur dieser Thread, der Zeiger bleibt also gueltig. */
    for (;;) {
      stream_t *s;
      pthread_mutex_lock(&st_lock);
      for (s = st_all; s && !(s->resume && s->running); s = s->next) {}
      if (s) s->resume = s->paused = 0;
      pthread_mutex_unlock(&st_lock);
      if (!s) break;
      curl_easy_pause(s->r->c, CURLPAUSE_CONT);
    }
    curl_multi_perform(st_multi, &n);
    CURLMsg *m;
    while ((m = curl_multi_info_read(st_multi, &n))) {
      if (m->msg != CURLMSG_DONE) continue;
      CURL *c = m->easy_handle;
      int rc = -(int)m->data.result;
      stream_t *s = NULL;
      curl_easy_getinfo(c, CURLINFO_PRIVATE, (char **)&s);
      curl_multi_remove_handle(st_multi, c);
      pthread_mutex_lock(&st_lock);
      s->running = 0;
      s->rc = rc;
      s->ended = 1;
      st_signal();
      pthread_mutex_unlock(&st_lock);
    }
    curl_multi_poll(st_multi, NULL, 0, unclaimed ? 1000 : 60000, NULL);
  }
}
static void st_kick(void) {
  pthread_mutex_lock(&st_lock); /* fw_stream_stop raeumt st_multi weg */
  if (st_thread_on) curl_multi_wakeup(st_multi);
  pthread_mutex_unlock(&st_lock);
}

/* eventfd fuer den Reactor; bleibt bis zum Prozessende offen. */
int32_t fw_stream_fd(void) {
  pthread_mutex_lock(&st_lock);
  if (st_fd < 0) st_fd = eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC);
  int fd = st_fd;
  pthread_mutex_unlock(&st_lock);
  return fd;
}
void fw_stream_clear(void) {
  uint64_t v;
  if (read(st_fd, &v, sizeof v) < 0) { /* nichts offen */ }
}
/* Neue Nummer oder 0, wenn zu viele Streams offen sind. */
uint64_t fw_stream_new(void) {
  pthread_once(&g_once, init_once);
  stream_t *s = calloc(1, sizeof *s);
  if (!s) return 0;
  s->born = mono_ms();
  pthread_mutex_lock(&st_lock);
  if (st_count >= ST_MAX || st_stop) { pthread_mutex_unlock(&st_lock); free(s); return 0; }
  if (!st_thread_on) {
    if (!st_multi) st_multi = curl_multi_init();
    if (!st_multi || pthread_create(&st_thread, NULL, st_main, NULL)) { pthread_mutex_unlock(&st_lock); free(s); return 0; }
    st_thread_on = 1;
  }
  s->id = st_next++;
  s->next = st_all;
  st_all = s;
  st_count++;
  uint64_t id = s->id;
  pthread_mutex_unlock(&st_lock);
  return id;
}
/* Schreibt den Stream dem Konto dieses Threads zu; -1, wenn es schon max offene hat. */
int32_t fw_stream_own(uint64_t id, int32_t max) {
  int own = 0;
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  for (stream_t *o = st_all; o; o = o->next) own += o != s && o->owner == t_owner;
  if (s && own < max) s->owner = t_owner;
  pthread_mutex_unlock(&st_lock);
  return own < max ? 0 : -1;
}
/* Der Reactor hat den Stream uebernommen und verwirft ihn spaeter selbst. */
int32_t fw_stream_claim(uint64_t id) {
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  int ok = s && !s->dropped;
  if (ok) s->claimed = 1;
  pthread_mutex_unlock(&st_lock);
  return ok ? 0 : -1;
}
static int st_set(uint8_t **p, size_t *pn, const uint8_t *v, size_t n) {
  uint8_t *q = malloc(n ? n : 1);
  if (!q) return 0;
  if (n) memcpy(q, v, n);
  free(*p);
  *p = q;
  *pn = n;
  return 1;
}
/* Kopfzeilen "Name: Wert\n" fuer die Antwort an den Client. */
int32_t fw_stream_set_head(uint64_t id, const uint8_t *v, size_t n) {
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  int ok = s && st_set(&s->head, &s->headn, v, n);
  pthread_mutex_unlock(&st_lock);
  return ok ? 0 : -1;
}
/* Startet die mit fw_req_new/fw_req_header vorbereitete POST-Anfrage und uebernimmt
 * sie in jedem Fall. collect > 0: Antwort bis zu dieser Groesse sammeln. */
int32_t fw_stream_start(uint64_t id, uint64_t req, const uint8_t *body, size_t n, uint64_t collect, const uint8_t *tag, size_t tn) {
  req_t *r = R(req);
  uint8_t *up = malloc(n ? n : 1);
  if (up && n) memcpy(up, body, n);
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  if (!up || !s || s->dropped || s->r || st_stop || !st_set(&s->tag, &s->tagn, tag, tn)) {
    pthread_mutex_unlock(&st_lock);
    free(up);
    fw_req_free(req);
    return -1;
  }
  s->r = r;
  s->up = up;
  s->upn = n;
  s->collect = collect > 0;
  s->limit = collect ? collect : ST_ERROR_MAX;
  curl_easy_setopt(r->c, CURLOPT_PROTOCOLS_STR, "http,https");
  curl_easy_setopt(r->c, CURLOPT_HTTP_VERSION, (long)CURL_HTTP_VERSION_1_1);
  curl_easy_setopt(r->c, CURLOPT_HTTPHEADER, r->hdr);
  curl_easy_setopt(r->c, CURLOPT_POSTFIELDSIZE_LARGE, (curl_off_t)n);
  curl_easy_setopt(r->c, CURLOPT_POSTFIELDS, (char *)up);
  /* Auf einer wiederverwendeten, inzwischen toten Verbindung schickt curl den POST
   * noch einmal. Eine KI-Anfrage kostet Geld: hoechstens einmal senden. */
  curl_easy_setopt(r->c, CURLOPT_FRESH_CONNECT, 1L);
  curl_easy_setopt(r->c, CURLOPT_FORBID_REUSE, 1L);
  curl_easy_setopt(r->c, CURLOPT_LOW_SPEED_LIMIT, 1L);
  curl_easy_setopt(r->c, CURLOPT_LOW_SPEED_TIME, ST_IDLE_S);
  curl_easy_setopt(r->c, CURLOPT_WRITEFUNCTION, st_on_body);
  curl_easy_setopt(r->c, CURLOPT_WRITEDATA, s);
  curl_easy_setopt(r->c, CURLOPT_HEADERFUNCTION, st_on_head);
  curl_easy_setopt(r->c, CURLOPT_HEADERDATA, s);
  curl_easy_setopt(r->c, CURLOPT_PRIVATE, s);
  s->start = 1;
  pthread_mutex_unlock(&st_lock);
  st_kick();
  return 0;
}
/* Fertige Antwort statt (oder nach) einer Uebertragung. */
int32_t fw_stream_reply(uint64_t id, int32_t status, const uint8_t *body, size_t n) {
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  int ok = s && !s->running && !s->start && s->ready != 1 && st_set(&s->buf, &s->len, body, n);
  if (ok) {
    s->cap = n ? n : 1;
    s->off = 0;
    s->status = status;
    s->ready = 2;
    st_signal();
  }
  pthread_mutex_unlock(&st_lock);
  return ok ? 0 : -1;
}
/* -1 unbekannt; Bits 0-1: ready, Bit 2: es kommt nichts mehr nach. */
int32_t fw_stream_state(uint64_t id) {
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  int v = s ? s->ready | (s->ready == 2 || s->ended ? 4 : 0) : -1;
  pthread_mutex_unlock(&st_lock);
  return v;
}
int32_t fw_stream_status(uint64_t id) {
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  int v = s ? s->status : 0;
  pthread_mutex_unlock(&st_lock);
  return v;
}
/* 0 ok, -CURLcode; -42 verworfen, -1000 Antwort groesser als erlaubt. */
int32_t fw_stream_rc(uint64_t id) {
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  int v = s ? (s->dropped ? -CURLE_ABORTED_BY_CALLBACK : s->truncated ? -1000 : s->rc) : -1;
  pthread_mutex_unlock(&st_lock);
  return v;
}
int64_t fw_stream_total(uint64_t id) {
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  int64_t v = s ? s->total : 0;
  pthread_mutex_unlock(&st_lock);
  return v;
}
/* 1, wenn die Antwort vollstaendig ankam, auch wenn der Client danach schon abgeraeumt hat. */
int32_t fw_stream_whole(uint64_t id) {
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  int32_t v = s && s->ended && !s->truncated && s->rc == 0;
  pthread_mutex_unlock(&st_lock);
  return v;
}
int64_t fw_stream_avail(uint64_t id) {
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  int64_t v = s ? (int64_t)s->len : -1;
  pthread_mutex_unlock(&st_lock);
  return v;
}
int64_t fw_stream_read(uint64_t id, uint8_t *out, size_t cap) {
  int kick = 0;
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  size_t n = s ? (s->len < cap ? s->len : cap) : 0;
  if (n) {
    memcpy(out, s->buf + s->off, n);
    s->off += n;
    s->len -= n;
    if (!s->len) s->off = 0;
    if (s->paused && !s->resume && s->len <= ST_WINDOW / 2) s->resume = kick = 1;
  }
  pthread_mutex_unlock(&st_lock);
  if (kick) st_kick();
  return (int64_t)n;
}
static int64_t st_copy(const uint8_t *p, size_t n, uint8_t *out, size_t cap) {
  if (n > cap) return -1;
  if (n) memcpy(out, p, n);
  return (int64_t)n;
}
int64_t fw_stream_head(uint64_t id, uint8_t *out, size_t cap) {
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  int64_t v = s ? st_copy(s->head, s->headn, out, cap) : -1;
  pthread_mutex_unlock(&st_lock);
  return v;
}
int64_t fw_stream_tag(uint64_t id, uint8_t *out, size_t cap) {
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  int64_t v = s ? st_copy(s->tag, s->tagn, out, cap) : -1;
  pthread_mutex_unlock(&st_lock);
  return v;
}
/* Naechste beendete Uebertragung, deren Ende noch niemand abgeholt hat; 0 = keine. */
uint64_t fw_stream_ended(void) {
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_all;
  while (s && !(s->ended && !s->fetched)) s = s->next;
  uint64_t id = s ? s->id : 0;
  if (s) s->fetched = 1;
  pthread_mutex_unlock(&st_lock);
  return id;
}
static void st_mark(uint64_t id, int drop) {
  pthread_mutex_lock(&st_lock);
  stream_t *s = st_find(id);
  if (s) { if (drop) s->dropped = 1; else s->settled = 1; }
  pthread_mutex_unlock(&st_lock);
  if (s) st_kick();
}
void fw_stream_settle(uint64_t id) { st_mark(id, 0); }
/* Client weg oder Antwort vollstaendig: bricht den Upstream ab, falls er noch laeuft. */
void fw_stream_drop(uint64_t id) { st_mark(id, 1); }
int64_t fw_stream_count(void) {
  pthread_mutex_lock(&st_lock);
  int64_t n = st_count;
  pthread_mutex_unlock(&st_lock);
  return n;
}
/* Beendet den Thread und alle Uebertragungen. Danach entstehen keine neuen Streams. */
void fw_stream_stop(void) {
  pthread_mutex_lock(&st_lock);
  int on = st_thread_on;
  st_stop = 1;
  pthread_mutex_unlock(&st_lock);
  if (!on) return;
  curl_multi_wakeup(st_multi);
  pthread_join(st_thread, NULL);
  pthread_mutex_lock(&st_lock);
  st_thread_on = 0;
  while (st_all) {
    stream_t *s = st_all;
    st_all = s->next;
    if (s->running) curl_multi_remove_handle(st_multi, s->r->c);
    st_free(s);
  }
  st_count = 0;
  pthread_mutex_unlock(&st_lock);
  curl_multi_cleanup(st_multi);
  st_multi = NULL;
}
