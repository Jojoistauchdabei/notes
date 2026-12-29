/* LD_PRELOAD nur fuer test/backup.test.js: Uhrzeit (T_NOW_MS), volle Platte
 * (T_FULL) und gestoerte Kopien von docs.db (T_COPY=error|short|kill). So bleibt
 * das ausgelieferte Programm frei von Testhaken.
 *   clang -shared -fPIC -o shim.so shim.c -ldl */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>
#include <sys/vfs.h>
#include <time.h>
#include <unistd.h>
static int victim = -1;
static size_t wrote;
int clock_gettime(clockid_t c, struct timespec *t) {
  static int (*real)(clockid_t, struct timespec *);
  if (!real) real = dlsym(RTLD_NEXT, "clock_gettime");
  const char *now = getenv("T_NOW_MS");
  if (!now || c != CLOCK_REALTIME) return real(c, t);
  long long ms = atoll(now);
  t->tv_sec = ms / 1000; t->tv_nsec = ms % 1000 * 1000000;
  return 0;
}
int statfs(const char *p, struct statfs *s) {
  static int (*real)(const char *, struct statfs *);
  if (!real) real = dlsym(RTLD_NEXT, "statfs");
  int rc = real(p, s);
  const char *full = getenv("T_FULL");
  if (!rc && full && !strcmp(p, full)) { s->f_bavail = 10; s->f_bsize = 4096; }
  return rc;
}
int open(const char *p, int flags, ...) {
  static int (*real)(const char *, int, ...);
  if (!real) real = dlsym(RTLD_NEXT, "open");
  va_list a; va_start(a, flags);
  int mode = flags & O_CREAT ? va_arg(a, int) : 0;
  va_end(a);
  int fd = real(p, flags, mode);
  size_t n = strlen(p);
  /* Nur fw_fs_copy oeffnet docs.db genau so; SQLite nimmt O_RDWR. */
  if (getenv("T_COPY") && (flags & O_ACCMODE) == O_WRONLY && (flags & O_CREAT) && n > 7 && !strcmp(p + n - 7, "docs.db")) { victim = fd; wrote = 0; }
  return fd;
}
ssize_t write(int fd, const void *b, size_t n) {
  static ssize_t (*real)(int, const void *, size_t);
  if (!real) real = dlsym(RTLD_NEXT, "write");
  if (fd != victim || fd < 0) return real(fd, b, n);
  if (wrote < 100) { size_t k = n < 100 - wrote ? n : 100 - wrote; ssize_t w = real(fd, b, k); if (w > 0) wrote += (size_t)w; }
  const char *mode = getenv("T_COPY");
  if (!strcmp(mode, "kill")) raise(SIGKILL);
  if (!strcmp(mode, "error")) { errno = EIO; return -1; }
  return (ssize_t)n;
}
