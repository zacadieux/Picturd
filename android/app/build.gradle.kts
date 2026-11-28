plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Release signing comes from the environment (GitHub secrets in CI). Without it the
// release build is signed with the debug key so it still installs.
val keystoreFile = System.getenv("PICTURD_KEYSTORE")?.let { file(it) }?.takeIf { it.exists() }

android {
    namespace = "app.picturd"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.picturd"
        minSdk = 26
        targetSdk = 35
        versionCode = (System.getenv("PICTURD_VERSION_CODE") ?: "1").toInt()
        versionName = "1.0." + (System.getenv("PICTURD_VERSION_CODE") ?: "0")
    }

    signingConfigs {
        if (keystoreFile != null) {
            create("release") {
                storeFile = keystoreFile
                storePassword = System.getenv("PICTURD_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("PICTURD_KEY_ALIAS") ?: "picturd"
                keyPassword = System.getenv("PICTURD_KEY_PASSWORD") ?: System.getenv("PICTURD_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (keystoreFile != null) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { buildConfig = true }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
