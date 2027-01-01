# Swarm HQ on a phone

For a browser install, open the shared HTTPS workspace on your phone, sign in and use Add to Home Screen. The installed web client uses the same browser session. The coordinator must be reachable for project data and decisions. Local desktop workspaces on 127.0.0.1 stay on that computer.

## Connect the native Android or iOS client

Use the [shared PostgreSQL coordinator](setup.md) with HTTPS, a certificate your phone trusts, and either GitHub or password sign-in. Keep the address private. Both clients include the interface in the app package and send API requests directly to the coordinator. A phone needs no Git checkout, GitHub token or runner.

1. Sign in to your own workspace in a browser, including on the phone itself if desired. Open **Runners → Pair a phone**.
2. Enter the exact HTTPS address, a recognizable device name and all five groups of the code in Swarm HQ. Treat the code as an owner credential. Never enter it into a link supplied by another person. A new code replaces the prior one from the same browser session. Codes expire in five minutes and a successful connection consumes the code.
3. Open HQ to see blockers, switch projects or inspect a plan before approval. The phone can manage every project, hire employees, increase attempt limits and pause or resume the whole company. Only the browser manages device access. Phone access lasts seven days. Pair again after expiration.
4. To disconnect, sign out on the phone or use **Runners → Revoke phone** in the browser. Browser logout invalidates its outstanding code. Previously paired phones have independent sessions. Revocation rejects future requests, and an online client clears the session on its next check. A disconnected phone may still show its last screen. Use a device lock.

If the workspace becomes unreachable on startup, check the address and certificate. Forgetting a session locally while offline still requires revoking it from a browser.

## Open a task from the phone browser

1. Open the task in your shared HTTPS workspace on a PC. Copy the browser address while the task panel is open. Use a trusted channel to move the address to your phone. The address identifies the coordinator, project, revision and task.
2. Open the address in your phone browser. Sign in if needed. In the task panel choose **Open in Swarm HQ on this phone**. If the app is missing or your browser blocks the prompt, keep using the browser.
3. The paired app shows **Task link received**. Check the project name and task ID, then choose **View linked task** or **Dismiss**. An unpaired app asks you to pair first. Reopen the link after pairing. A task from an older plan can show **Task unavailable**.

The app link contains only the project ID, revision ID and task key. An app link cannot configure a server, pair a device, authorize a task or submit a decision. The app uses the workspace already paired on that device. Treat identifiers as private. [Other applications can register the same custom URL scheme](https://developer.apple.com/documentation/Xcode/defining-a-custom-url-scheme-for-your-app). Share the HTTPS browser address and check which app opens. The current clients do not send push notifications.

## Set an inbox reminder

In the paired Android or iOS app, go to **HQ → Review decisions later**. Choose **Remind me in 15 minutes** and allow notifications if prompted. Choose **Cancel reminder** to remove it. You can keep one reminder on this phone. It uses a [local notification](https://capacitorjs.com/docs/apis/local-notifications). The phone may delay it. The app does not ask for exact alarm access.

The notification says “Check your decisions inbox.” It contains no project details, link, account or credentials. Tap it to refresh HQ and focus the inbox. Only a successful workspace read can open the inbox from a reminder. On a broken connection the current screen stays in place while the app retries. If the phone needs pairing it stays on the pairing screen. A tap never submits a decision.

This is a personal reminder. It can still appear after someone else clears the queue. Signing out or detecting revocation asks the phone to clear the reminder. A phone that is offline or closed cannot detect remote revocation until it connects again. If you do not want reminders on the lock screen, change the notification settings on your phone.

## Build development packages

Open the [mobile workflow](https://github.com/hassanraza-ai/Swarm/actions/workflows/mobile.yml) for test artifacts. Each run identifies its source commit. Extract the Android debug APK or the iOS Simulator zip for the platform you want to test.

Use Node 22.13+ and run `npm ci` from the root. The [Capacitor toolchain](https://capacitorjs.com/docs/getting-started/environment-setup) creates ignored platform directories. Use the npm command again after changing web code or plugins. Keep reproducible platform changes in [scripts/mobile.mjs](../scripts/mobile.mjs). A bare Capacitor sync can overwrite the bundled content policy.

### Android

Install Android Studio, SDK 36 and JDK 21. From the repository root run

```sh
npm run mobile -- android
cd android
./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

On Windows use `gradlew.bat`. The debug key may differ across clean builds. Uninstalling an old build removes its local data, so revoke it first. Debug builds are intended for controlled testing.

### iOS

On a Mac with Xcode and an iOS Simulator runtime, run

```sh
npm run mobile -- ios
open ios/App/App.xcodeproj
```

Select the App scheme and an iPhone simulator. For a physical phone, select an authorized team and unique bundle ID in Signing & Capabilities and build on that device. A simulator archive cannot be installed on physical iPhones.

## Verification

The [secure storage plugin](https://github.com/aparajita/capacitor-secure-storage) holds the coordinator address and phone credential. Swarm requests device-only, unlocked access on iOS and disables Android app backup. Browser fallback storage is disabled for the phone flow. The API accepts only native shell origins with a dedicated bearer credential. The coordinator stores hashes of codes and phone tokens.

On each physical platform record the OS, build SHA, network, permission prompts and time to first usable view. Test a task link on cold and warm launch, a link to a different workspace, a retired revision, notification permission denial, scheduling and cancellation, a lock-screen tap after a decision was resolved elsewhere, an invalid certificate, offline startup, lock and resume, room switching, blocked work, rejected stale approval, sign-out and remote revocation. Confirm exactly one corresponding decision on a separate PC. Keep secrets, repository text and user data out of evidence.
