plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

version = "1.0.0"

android {
    namespace = "com.example.xhamster"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.example.xhamster"
        minSdk = 21
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    kotlinOptions {
        jvmTarget = "1.8"
    }
}

cloudstream {
    language = "en"
    description = "xHamster provider for CloudStream"
    authors = listOf("yourname")
    status = 1
    tvTypes = listOf("NSFW", "Movie")
    iconUrl = "https://xhamster.com/favicon.ico"
}

dependencies {
    // আপনার আসল ফাইলে যে ভার্সন লেখা আছে সেটাই রাখুন
    compileOnly("com.github.recloudstream:cloudstream:4.5.0")
}