#include "PluginProbe.h"
#include "LockedUseAuthorization.h"
#include <Security/Authorization.h>
#include <Security/Security.h>
#include <Security/AuthorizationTags.h>
#include <string.h>

typedef struct {
    AuthorizationResult result;
    int decisions, deactivations, passwordReads, hintReads, identityReads, passwordInHint;
    const AuthorizationValue *password;
} Engine;
static OSStatus result(AuthorizationEngineRef ref, AuthorizationResult value) {
    Engine *engine = (Engine *)ref; engine->result = value; engine->decisions++; return errSecSuccess;
}
static OSStatus deactivated(AuthorizationEngineRef ref) {
    ((Engine *)ref)->deactivations++; return errSecSuccess;
}
static OSStatus context(AuthorizationEngineRef ref, const char *key, AuthorizationContextFlags *flags, const AuthorizationValue **value) {
    Engine *engine = (Engine *)ref;
    (void)flags;
    if (!strcmp(key, kAuthorizationEnvironmentPassword)) {
        engine->passwordReads++;
        *value = engine->passwordInHint ? NULL : engine->password;
        return errSecSuccess;
    }
    engine->identityReads++;
    *value = NULL;
    return errAuthorizationInternal;
}

static OSStatus hint(AuthorizationEngineRef ref, const char *key, const AuthorizationValue **value) {
    Engine *engine = (Engine *)ref;
    if (strcmp(key, kAuthorizationEnvironmentPassword)) return errAuthorizationInternal;
    engine->hintReads++;
    *value = engine->passwordInHint ? engine->password : NULL;
    return errSecSuccess;
}

int plugin_rejects_password_request(int empty, int inHint) {
    char dummy[] = "test-only-password";
    AuthorizationValue password = { .length = empty ? 0 : sizeof(dummy) - 1, .data = dummy };
    Engine engine = { .password = &password, .passwordInHint = inHint };
    AuthorizationCallbacks callbacks = { .version = kAuthorizationCallbacksVersion,
        .SetResult = result, .DidDeactivate = deactivated, .GetContextValue = context, .GetHintValue = hint };
    AuthorizationPluginRef plugin = NULL;
    const AuthorizationPluginInterface *api = NULL;
    if (AuthorizationPluginCreate(&callbacks, &plugin, &api) != errSecSuccess) return 1;
    AuthorizationMechanismRef mechanism = NULL;
    if (api->MechanismCreate(plugin, (AuthorizationEngineRef)&engine, "allow", &mechanism) != errSecSuccess) return 2;
    api->MechanismInvoke(mechanism);
    api->MechanismDestroy(mechanism);
    api->PluginDestroy(plugin);
    return engine.decisions == 1 && engine.result == kAuthorizationResultDeny &&
        engine.passwordReads == 1 && engine.hintReads == inHint && engine.identityReads == 0 &&
        engine.password == &password && !strcmp(dummy, "test-only-password") ? 0 : 3;
}

int plugin_rejects_unbound_request(void) {
    Engine engine = {0};
    AuthorizationCallbacks callbacks = { .version = kAuthorizationCallbacksVersion,
        .SetResult = result, .DidDeactivate = deactivated, .GetContextValue = context, .GetHintValue = hint };
    AuthorizationPluginRef plugin = NULL;
    const AuthorizationPluginInterface *api = NULL;
    if (AuthorizationPluginCreate(&callbacks, &plugin, &api) != errSecSuccess) return 1;
    AuthorizationMechanismRef mechanism = NULL;
    if (api->MechanismCreate(plugin, (AuthorizationEngineRef)&engine, "unknown", &mechanism) == errSecSuccess) return 2;
    if (api->MechanismCreate(plugin, (AuthorizationEngineRef)&engine, "allow", &mechanism) != errSecSuccess) return 3;
    api->MechanismInvoke(mechanism);
    api->MechanismDeactivate(mechanism);
    api->MechanismDestroy(mechanism);
    api->PluginDestroy(plugin);
    return engine.decisions == 1 && engine.result == kAuthorizationResultDeny && engine.deactivations == 1 ? 0 : 4;
}
