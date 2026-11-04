#pragma once
#include <stdbool.h>
#include <sys/types.h>

bool lu_peer_matches(int fd, const char *requirement, uid_t expected_uid);
bool lu_process_matches(pid_t pid, const char *requirement);
int lu_listen(const char *path);
// Hold the returned descriptor for the listener lifetime; stale owned sockets
// may be removed only while this exclusive claim is held.
int lu_claim_endpoint(const char *path);
int lu_connect(const char *path);
int lu_accept(int listener);
bool lu_read(int fd, void *bytes, size_t size);
bool lu_write(int fd, const void *bytes, size_t size);
