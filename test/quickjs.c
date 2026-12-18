// SPDX-License-Identifier: AGPL-3.0-or-later
// Line transport for either host's unmodified QuickJS sources and coda-host.js.
// The Node test driver plays the part of the host, including network and WebView.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "quickjs.h"

static JSValue bridge(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
    const char *data = JS_ToCString(ctx, argv[0]);
    if (!data) return JS_EXCEPTION;
    puts(data);
    JS_FreeCString(ctx, data);
    fflush(stdout);
    char *reply = NULL;
    size_t capacity = 0;
    ssize_t len = getline(&reply, &capacity, stdin);
    JSValue result = len > 0 ? JS_NewStringLen(ctx, reply, len) :
        JS_ThrowInternalError(ctx, "closed bridge");
    free(reply);
    return result;
}

int main(void) {
    JSRuntime *runtime = JS_NewRuntime();
    JS_SetMemoryLimit(runtime, 96 * 1024 * 1024);
    JSContext *ctx = JS_NewContext(runtime);
    JSValue global = JS_GetGlobalObject(ctx);
    JS_SetPropertyStr(ctx, global, "callNative", JS_NewCFunction(ctx, bridge, "callNative", 1));
    JS_FreeValue(ctx, global);
    char *line = NULL;
    size_t capacity = 0;
    while (getline(&line, &capacity, stdin) > 0) {
        JSValue result = JS_Eval(ctx, line, strlen(line), "test", JS_EVAL_TYPE_GLOBAL);
        if (JS_IsException(result)) return 1;
        JS_FreeValue(ctx, result);
        JSContext *job;
        int status;
        while ((status = JS_ExecutePendingJob(runtime, &job)) > 0) {}
        if (status < 0) return 2;
        puts("idle");
        fflush(stdout);
    }
    free(line);
    JS_FreeContext(ctx);
    JS_FreeRuntime(runtime);
    return 0;
}
