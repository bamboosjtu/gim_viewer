plugins { id("com.android.library"); id("org.jetbrains.kotlin.android") }
android {
    namespace = "com.gimviewer.importer"
    compileSdk = 36
    ndkVersion = "28.2.13676358"
    defaultConfig { minSdk = 29 }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    sourceSets["main"].jniLibs.srcDir(layout.buildDirectory.dir("pluginRuntime/jniLibs"))
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("pluginRuntime/notices"))
}
dependencies { implementation(project(":tauri-android"))
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    testImplementation("junit:junit:4.13.2") }

val preparePluginRuntime by tasks.registering(Exec::class) {
    val prepare = file("runtime/prepare_runtime.py")
    val bridge = file("src/main/cpp/plugin_node.cpp")
    val output = layout.buildDirectory.dir("pluginRuntime/jniLibs").get().asFile
    val cache = layout.buildDirectory.dir("pluginRuntime/downloads").get().asFile
    val ndk = android.sdkDirectory.resolve("ndk/28.2.13676358")
    inputs.files(prepare, bridge)
    inputs.file(ndk.resolve("source.properties"))
    providers.environmentVariable("GIM_NODE_MOBILE_ARCHIVE").orNull?.let { inputs.file(it) }
    outputs.dir(output)
    outputs.dir(layout.buildDirectory.dir("pluginRuntime/notices"))
    val python = if (System.getProperty("os.name").startsWith("Windows")) "python" else "python3"
    commandLine(python, prepare, "--source", bridge, "--output", output, "--cache", cache, "--ndk", ndk)
}
tasks.named("preBuild") { dependsOn(preparePluginRuntime) }
