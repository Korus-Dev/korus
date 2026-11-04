#include "LockedUseIPC.h"
#include <Security/Security.h>
#include <bsm/libbsm.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/stat.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <string.h>
#include <poll.h>
#include <stdio.h>
#include <sys/file.h>
#include <os/log.h>

static bool matches(CFDictionaryRef attributes, const char *text) {
    SecCodeRef code = NULL;
    SecRequirementRef requirement = NULL;
    CFStringRef string = CFStringCreateWithCString(NULL, text, kCFStringEncodingUTF8);
    OSStatus status = string ? SecRequirementCreateWithString(string, kSecCSDefaultFlags, &requirement) : errSecAllocate;
    os_log(OS_LOG_DEFAULT, "LockedUse peer.requirement status=%d", (int)status);
    if (status == errSecSuccess) {
        status = SecCodeCopyGuestWithAttributes(NULL, attributes, kSecCSDefaultFlags, &code);
        os_log(OS_LOG_DEFAULT, "LockedUse peer.lookup status=%d", (int)status);
    }
    if (status == errSecSuccess) {
        status = SecCodeCheckValidity(code, kSecCSStrictValidate, requirement);
        os_log(OS_LOG_DEFAULT, "LockedUse peer.validate status=%d", (int)status);
    }
    bool ok = status == errSecSuccess;
    if (code) CFRelease(code);
    if (requirement) CFRelease(requirement);
    if (string) CFRelease(string);
    return ok;
}

bool lu_peer_matches(int fd, const char *requirement, uid_t expected_uid) {
    audit_token_t token;
    socklen_t size = sizeof(token);
    if (getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) || size != sizeof(token)) {
        os_log(OS_LOG_DEFAULT, "LockedUse peer.token failed errno=%d", errno);
        return false;
    }
    if (expected_uid != (uid_t)-1 && audit_token_to_euid(token) != expected_uid) {
        os_log(OS_LOG_DEFAULT, "LockedUse peer.uid mismatch");
        return false;
    }
    CFDataRef data = CFDataCreate(NULL, (const UInt8 *)&token, sizeof(token));
    const void *keys[] = { kSecGuestAttributeAudit }, *values[] = { data };
    CFDictionaryRef attributes = CFDictionaryCreate(NULL, keys, values, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    bool ok = matches(attributes, requirement);
    CFRelease(attributes); CFRelease(data);
    return ok;
}

bool lu_process_matches(pid_t pid, const char *requirement) {
    CFNumberRef number = CFNumberCreate(NULL, kCFNumberIntType, &pid);
    const void *keys[] = { kSecGuestAttributePid }, *values[] = { number };
    CFDictionaryRef attributes = CFDictionaryCreate(NULL, keys, values, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    bool ok = matches(attributes, requirement);
    CFRelease(attributes); CFRelease(number);
    return ok;
}

static void bounded(int fd) {
    struct timeval timeout = { .tv_sec = 0, .tv_usec = 250000 };
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
    int yes = 1;
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, sizeof(yes));
    fcntl(fd, F_SETFD, FD_CLOEXEC);
}

static int socket_address(const char *path, struct sockaddr_un *address) {
    memset(address, 0, sizeof(*address));
    address->sun_family = AF_UNIX;
    address->sun_len = sizeof(*address);
    if (strlen(path) >= sizeof(address->sun_path)) { errno = ENAMETOOLONG; return -1; }
    strlcpy(address->sun_path, path, sizeof(address->sun_path));
    return 0;
}

int lu_connect(const char *path) {
    struct sockaddr_un address;
    if (socket_address(path, &address)) return -1;
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    bounded(fd);
    int flags = fcntl(fd, F_GETFL);
    if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK)) { close(fd); return -1; }
    if (connect(fd, (struct sockaddr *)&address, sizeof(address))) {
        if (errno != EINPROGRESS) { close(fd); return -1; }
        struct pollfd wait = { .fd = fd, .events = POLLOUT };
        int error = 0; socklen_t size = sizeof(error);
        if (poll(&wait, 1, 250) != 1 || getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &size) || error) { close(fd); return -1; }
    }
    if (fcntl(fd, F_SETFL, flags)) { close(fd); return -1; }
    return fd;
}

int lu_claim_endpoint(const char *path) {
    char lock_path[sizeof(((struct sockaddr_un *)0)->sun_path) + 6];
    if (strlen(path) >= sizeof(((struct sockaddr_un *)0)->sun_path)) return -1;
    snprintf(lock_path, sizeof(lock_path), "%s.lock", path);
    int fd = open(lock_path, O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (fd < 0) return -1;
    struct stat file;
    if (fstat(fd, &file) || !S_ISREG(file.st_mode) || file.st_uid != getuid()
        || (file.st_mode & 077) || flock(fd, LOCK_EX | LOCK_NB)) { close(fd); return -1; }
    if (lstat(path, &file) == 0) {
        if (!S_ISSOCK(file.st_mode) || file.st_uid != getuid() || unlink(path)) { close(fd); return -1; }
    } else if (errno != ENOENT) { close(fd); return -1; }
    return fd;
}

int lu_listen(const char *path) {
    struct sockaddr_un address;
    if (socket_address(path, &address)) return -1;
    // Never remove an existing endpoint: another broker may own it.
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    // accept must remain available across idle periods; only connected peers time out.
    fcntl(fd, F_SETFD, FD_CLOEXEC);
    if (bind(fd, (struct sockaddr *)&address, sizeof(address))) { close(fd); return -1; }
    // SecurityAgent runs under a different uid. Authorization uses peer audit tokens,
    // not socket accessibility; no command or grant-minting endpoint is exposed.
    if (chmod(path, 0666) || listen(fd, 8)) { close(fd); unlink(path); return -1; }
    return fd;
}

int lu_accept(int listener) {
    int fd = accept(listener, NULL, NULL);
    if (fd >= 0) bounded(fd);
    return fd;
}

bool lu_read(int fd, void *bytes, size_t size) {
    size_t done = 0;
    while (done < size) {
        ssize_t count = read(fd, (char *)bytes + done, size - done);
        if (count <= 0) return false;
        done += count;
    }
    return true;
}
bool lu_write(int fd, const void *bytes, size_t size) {
    size_t done = 0;
    while (done < size) {
        ssize_t count = write(fd, (const char *)bytes + done, size - done);
        if (count <= 0) return false;
        done += count;
    }
    return true;
}
