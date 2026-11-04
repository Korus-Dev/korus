#include "LockedUseAuthorization.h"
#include "LockedUseIPC.h"
#include <Security/Security.h>
#include <Security/AuthorizationTags.h>
#include <SystemConfiguration/SystemConfiguration.h>
#include <dlfcn.h>
#include <unistd.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <errno.h>
#include <os/log.h>

typedef struct { const AuthorizationCallbacks *callbacks; } Plugin;
typedef struct { Plugin *plugin; AuthorizationEngineRef engine; } Mechanism;

// Configuration comes from this signed, root-installed bundle, never caller input.
static bool configuration(char *path, size_t pathSize, char *requirement, size_t requirementSize, uid_t uid) {
    Dl_info location;
    if (!dladdr((void *)AuthorizationPluginCreate, &location)) return false;
    CFURLRef executable = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)location.dli_fname, strlen(location.dli_fname), false);
    if (!executable) return false;
    CFURLRef macOS = CFURLCreateCopyDeletingLastPathComponent(NULL, executable);
    CFURLRef contents = CFURLCreateCopyDeletingLastPathComponent(NULL, macOS);
    CFURLRef bundleURL = CFURLCreateCopyDeletingLastPathComponent(NULL, contents);
    CFBundleRef bundle = CFBundleCreate(NULL, bundleURL);
    CFStringRef host = bundle ? CFBundleGetValueForInfoDictionaryKey(bundle, CFSTR("LockedUseHostID")) : NULL;
    char hostID[100] = {0};
    bool ok = host && CFGetTypeID(host) == CFStringGetTypeID() && CFStringGetCString(host, hostID, sizeof(hostID), kCFStringEncodingUTF8);
    for (size_t i = 0; ok && hostID[i]; i++) {
        char c = hostID[i];
        ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-';
    }
    SecStaticCodeRef code = NULL;
    CFDictionaryRef signing = NULL;
    char teamID[32] = {0};
    os_log(OS_LOG_DEFAULT, "LockedUse plugin.configuration hostValid=%d", ok);
    if (ok) {
        OSStatus status = SecStaticCodeCreateWithPath(bundleURL, kSecCSDefaultFlags, &code);
        os_log(OS_LOG_DEFAULT, "LockedUse plugin.code status=%d", (int)status);
        if (status == errSecSuccess) {
            status = SecCodeCopySigningInformation(code, kSecCSSigningInformation, &signing);
            os_log(OS_LOG_DEFAULT, "LockedUse plugin.signingInformation status=%d", (int)status);
        }
        ok = status == errSecSuccess;
    }
    CFStringRef team = signing ? CFDictionaryGetValue(signing, kSecCodeInfoTeamIdentifier) : NULL;
    ok = ok && team && CFStringGetCString(team, teamID, sizeof(teamID), kCFStringEncodingUTF8);
    os_log(OS_LOG_DEFAULT, "LockedUse plugin.configuration teamValid=%d", ok);
    if (ok) {
        int count = snprintf(path, pathSize, "/tmp/%s.locked-%u.sock", hostID, uid);
        ok = count > 0 && (size_t)count < pathSize;
        snprintf(requirement, requirementSize, "anchor apple generic and certificate leaf[subject.OU] = \"%s\" and identifier \"%s.locked-use\"", teamID, hostID);
    }
    if (signing) CFRelease(signing);
    if (code) CFRelease(code);
    if (bundle) CFRelease(bundle);
    CFRelease(bundleURL); CFRelease(contents); CFRelease(macOS); CFRelease(executable);
    return ok;
}

static OSStatus destroy(AuthorizationPluginRef plugin) { free(plugin); return errSecSuccess; }
static OSStatus create(AuthorizationPluginRef plugin, AuthorizationEngineRef engine, AuthorizationMechanismId id, AuthorizationMechanismRef *out) {
    if (strcmp(id, "allow")) return errAuthorizationInternal;
    Mechanism *mechanism = calloc(1, sizeof(*mechanism));
    if (!mechanism) return errAuthorizationInternal;
    mechanism->plugin = (Plugin *)plugin; mechanism->engine = engine;
    *out = (AuthorizationMechanismRef)mechanism;
    return errSecSuccess;
}
static OSStatus invoke(AuthorizationMechanismRef reference) {
    os_log(OS_LOG_DEFAULT, "LockedUse plugin.invoke");
    Mechanism *mechanism = (Mechanism *)reference;
    // A broker grant is not proof of a password. Even an empty password item can
    // send loginwindow through its password/keychain path after an Allow result.
    // Leave supplied credentials untouched for Apple's normal fallback rule.
    const AuthorizationCallbacks *callbacks = mechanism->plugin->callbacks;
    const AuthorizationValue *password = NULL;
    AuthorizationContextFlags passwordFlags = 0;
    OSStatus passwordStatus = callbacks->GetContextValue
        ? callbacks->GetContextValue(mechanism->engine, kAuthorizationEnvironmentPassword, &passwordFlags, &password)
        : errAuthorizationInternal;
    bool passwordFree = passwordStatus == errSecSuccess && password == NULL;
    if (passwordFree) {
        passwordStatus = callbacks->GetHintValue
            ? callbacks->GetHintValue(mechanism->engine, kAuthorizationEnvironmentPassword, &password)
            : errAuthorizationInternal;
        passwordFree = passwordStatus == errSecSuccess && password == NULL;
    }
    if (!passwordFree) {
        os_log(OS_LOG_DEFAULT, "LockedUse plugin.result approved=0 credentialFree=0");
        return callbacks->SetResult(mechanism->engine, kAuthorizationResultDeny);
    }
    uid_t uid = 0; gid_t gid = 0;
    CFStringRef user = SCDynamicStoreCopyConsoleUser(NULL, &uid, &gid);
    bool approved = false;
    if (user && uid > 0) {
        const AuthorizationValue *context = NULL;
        AuthorizationContextFlags flags = 0;
        // Never authorize another user's login or initial login/FileVault boot.
        OSStatus contextStatus = mechanism->plugin->callbacks->GetContextValue(mechanism->engine, "uid", &flags, &context);
        bool bound = contextStatus == errSecSuccess && context && context->length == sizeof(uid_t) && *(const uid_t *)context->data == uid;
        os_log(OS_LOG_DEFAULT, "LockedUse plugin.context status=%d sessionBound=%d", (int)contextStatus, bound);
        if (bound) {
            char path[104], requirement[512];
            if (configuration(path, sizeof(path), requirement, sizeof(requirement), uid)) {
                int fd = lu_connect(path);
                os_log(OS_LOG_DEFAULT, "LockedUse plugin.connect success=%d errno=%d", fd >= 0, fd >= 0 ? 0 : errno);
                if (fd >= 0) {
                    unsigned char reply = 0;
                    bool trusted = lu_peer_matches(fd, requirement, uid);
                    bool sent = trusted && lu_write(fd, &uid, sizeof(uid));
                    bool received = sent && lu_read(fd, &reply, 1);
                    approved = received && reply == 1;
                    os_log(OS_LOG_DEFAULT, "LockedUse plugin.exchange trusted=%d sent=%d received=%d approved=%d", trusted, sent, received, approved);
                    close(fd);
                }
            }
        }
    }
    if (user) CFRelease(user);
    os_log(OS_LOG_DEFAULT, "LockedUse plugin.result approved=%d", approved);
    return mechanism->plugin->callbacks->SetResult(mechanism->engine, approved ? kAuthorizationResultAllow : kAuthorizationResultDeny);
}
static OSStatus deactivate(AuthorizationMechanismRef reference) {
    Mechanism *m = (Mechanism *)reference;
    return m->plugin->callbacks->DidDeactivate(m->engine);
}
static OSStatus destroyMechanism(AuthorizationMechanismRef reference) { free(reference); return errSecSuccess; }
static const AuthorizationPluginInterface interface = { kAuthorizationPluginInterfaceVersion, destroy, create, invoke, deactivate, destroyMechanism };
OSStatus AuthorizationPluginCreate(const AuthorizationCallbacks *callbacks, AuthorizationPluginRef *out, const AuthorizationPluginInterface **outInterface) {
    os_log(OS_LOG_DEFAULT, "LockedUse plugin.create");
    if (!callbacks || !out || !outInterface) return errAuthorizationInternal;
    Plugin *plugin = calloc(1, sizeof(*plugin));
    if (!plugin) return errAuthorizationInternal;
    plugin->callbacks = callbacks; *out = (AuthorizationPluginRef)plugin; *outInterface = &interface;
    return errSecSuccess;
}
