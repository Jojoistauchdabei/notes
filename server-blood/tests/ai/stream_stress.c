/* Belastet den Stream-Teil aus fw_native.c mit mehreren Threads, fuer Sanitizer:
 * cc -g -fsanitize=thread  test/stream_stress.c -lsqlite3 -lcrypto -lcurl -pthread && ./a.out URL */
#include "../native/fw_native.c"
#include <assert.h>
#include <stdio.h>
static const char *url;
static int bytes_ok, aborted;
static uint64_t ids[4096];
static int queued;
static pthread_mutex_t q = PTHREAD_MUTEX_INITIALIZER;
static void *worker(void *arg) {
  unsigned seed = (unsigned)(uintptr_t)arg;
  for (int i = 0; i < 60; i++) {
    uint64_t id = fw_stream_new();
    if (!id) { usleep(1000); continue; }
    uint64_t r = fw_req_new((const uint8_t *)url, strlen(url), 0, 0);
    fw_req_header(r, (const uint8_t *)"Content-Type: application/json", 30);
    const char *b = rand_r(&seed) % 3 ? "{\"messages\":[{\"content\":\"normal:40\"}]}" : "{\"messages\":[{\"content\":\"flood:6\"}]}";
    fw_stream_set_head(id, (const uint8_t *)"A: b\n", 5);
    int rc = fw_stream_start(id, r, (const uint8_t *)b, strlen(b), 0, (const uint8_t *)"t", 1);
    assert(!rc);
    pthread_mutex_lock(&q); ids[queued++] = id; pthread_mutex_unlock(&q);
    usleep(rand_r(&seed) % 3000);
  }
  return NULL;
}
int main(int argc, char **argv) {
  assert(argc == 2); url = argv[1]; fw_stream_fd();
  pthread_t t[4];
  for (uintptr_t i = 0; i < 4; i++) pthread_create(&t[i], NULL, worker, (void *)(i + 1));
  static uint8_t buf[32768]; unsigned seed = 9; int taken = 0, live = 0; uint64_t mine[4096];
  for (int spin = 0; spin < 20000; spin++) {
    fw_stream_clear();
    for (uint64_t e; (e = fw_stream_ended());) fw_stream_settle(e);
    pthread_mutex_lock(&q);
    while (taken < queued) { mine[live] = ids[taken++]; if (!fw_stream_claim(mine[live])) live++; }
    pthread_mutex_unlock(&q);
    for (int i = 0; i < live; i++) {
      int st = fw_stream_state(mine[i]);
      while ((st & 3) == 1 && fw_stream_read(mine[i], buf, sizeof buf) > 0) {}
      int gone = rand_r(&seed) % 400 == 0;
      if (gone) aborted++;
      if (gone || ((fw_stream_state(mine[i]) & 4) && !fw_stream_avail(mine[i]))) { if (!gone) bytes_ok++; fw_stream_drop(mine[i]); mine[i--] = mine[--live]; }
    }
    if (taken == 240 && !live) break;
    usleep(500);
  }
  for (int i = 0; i < 4; i++) pthread_join(t[i], NULL);
  usleep(200000);
  for (uint64_t e; (e = fw_stream_ended());) fw_stream_settle(e);
  usleep(200000);
  printf("fertig %d, abgebrochen %d, offen %d, uebrig %lld\n", bytes_ok, aborted, live, (long long)fw_stream_count());
  fw_stream_stop();
  return live || taken != 240;
}
