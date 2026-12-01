# Android APK Build Guide (GitHub Actions & Local Gradle)

This repository includes a complete **Capacitor + Gradle Android project** inside `android/` and an automated **GitHub Actions workflow** in `.github/workflows/build-android-apk.yml`.

## Option 1: One-Click APK Build on GitHub (Recommended)

1. Push this repository to GitHub (`main` or `master` branch).
2. Open your repository on GitHub and go to the **Actions** tab.
3. The **Build Android APK** workflow runs automatically on every push (or click **Run workflow** manually).
4. Once complete (~2–3 minutes), download the **`btc-puzzle-offline-debug-apk`** artifact from the workflow summary — unzip it and install `app-debug.apk` directly on any Android 7.0+ phone.

## Option 2: Build Locally (Android Studio / Gradle)

Requirements: Node.js 20+, Java 21 JDK, and Android SDK (API 36).

```bash
npm install
npm run build
npx cap sync android
cd android
./gradlew assembleDebug
```

The built APK will be at:
`android/app/build/outputs/apk/debug/app-debug.apk`
