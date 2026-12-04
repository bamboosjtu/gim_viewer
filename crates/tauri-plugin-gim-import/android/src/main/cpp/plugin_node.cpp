#include <jni.h>
#include <fcntl.h>
#include <unistd.h>
#include <cstring>
#include <string>
#include <vector>

// Public embedded Node entry point from the pinned Node Mobile release.
namespace node { int Start(int argc, char** argv); }

extern "C" JNIEXPORT jint JNICALL
Java_com_gimviewer_importer_runtime_PluginNative_start(
        JNIEnv* env, jobject, jbyteArray bootstrap, jint input, jint result, jint broker) {
    auto size = env->GetArrayLength(bootstrap);
    std::string script(size, '\0');
    env->GetByteArrayRegion(bootstrap, 0, size, reinterpret_cast<jbyte*>(script.data()));
    if (env->ExceptionCheck()) return -1;
    // Only the dedicated result descriptor carries protocol frames to the host.
    int discard = open("/dev/null", O_RDWR);
    if (discard < 0) return -1;
    dup2(discard, STDOUT_FILENO);
    dup2(discard, STDERR_FILENO);
    close(discard);
    std::vector<std::string> args{"node", "-e", script, "--", std::to_string(input),
                                  std::to_string(result), std::to_string(broker)};
    size_t total = 0;
    for (const auto& arg : args) total += arg.size() + 1;
    std::vector<char> storage(total);
    std::vector<char*> argv;
    char* cursor = storage.data();
    for (const auto& arg : args) {
        argv.push_back(cursor);
        std::memcpy(cursor, arg.c_str(), arg.size() + 1);
        cursor += arg.size() + 1;
    }
    argv.push_back(nullptr);
    return node::Start(static_cast<int>(args.size()), argv.data());
}
