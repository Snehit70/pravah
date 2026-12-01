import type { ExpoConfig } from "expo/config";

const IS_DEV = process.env.APP_VARIANT === "dev";
const IS_E2E = process.env.APP_VARIANT === "e2e";
if (IS_E2E && (process.env.PRAVAH_E2E !== "1" || !process.env.CI || process.env.EAS_BUILD_PROFILE)) {
  throw new Error("E2E builds are CI-only and cannot be published through EAS");
}
const IS_RELEASE_BUILD = Boolean(process.env.CI || process.env.EAS_BUILD_PROFILE);
const releaseVersion = process.env.EXPO_PUBLIC_MOBILE_RELEASE_VERSION;
const nativeRuntime = process.env.MOBILE_NATIVE_RUNTIME;
if (IS_RELEASE_BUILD && (!releaseVersion || !nativeRuntime)) {
  throw new Error("Mobile release builds require injected version and runtime");
}
const MOBILE_RELEASE_VERSION = releaseVersion ?? "0.0.0-dev";
const MOBILE_NATIVE_RUNTIME = nativeRuntime ?? "native-dev";
const androidVersionCode = process.env.MOBILE_ANDROID_VERSION_CODE
  ? Number(process.env.MOBILE_ANDROID_VERSION_CODE)
  : undefined;
if (
  androidVersionCode !== undefined &&
  (!Number.isInteger(androidVersionCode) || androidVersionCode < 1)
) {
  throw new Error("MOBILE_ANDROID_VERSION_CODE must be a positive integer");
}

const getPackageName = (): string => {
  if (IS_E2E) return "com.pravah.mobile.e2e";
  if (IS_DEV) return "com.pravah.mobile.dev";
  return "com.pravah.mobile";
};

const getAppName = (): string => {
  if (IS_E2E) return "Pravah E2E";
  if (IS_DEV) return "Pravah Dev";
  return "Pravah";
};

const config: ExpoConfig = {
  name: getAppName(),
  slug: "pravah-mobile",
  scheme: IS_E2E ? "pravah-e2e" : "pravah",
  version: MOBILE_RELEASE_VERSION,
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "automatic",
  plugins: [
    "expo-dev-client",
    [
      "expo-notifications",
      {
        icon: "./assets/notification-icon.png",
        color: "#6753c7",
      },
    ],
    "expo-font",
    "expo-secure-store",
    // Local mode database. Options are settled here on purpose: changing them
    // later changes the native fingerprint and forces another APK.
    [
      "expo-sqlite",
      {
        enableFTS: true,
        useSQLCipher: false,
      },
    ],
    [
      "expo-audio",
      {
        microphonePermission: false,
        recordAudioAndroid: false,
        enableBackgroundPlayback: false,
      },
    ],
    "expo-image",
    [
      "expo-image-picker",
      {
        photosPermission: "Allow Pravah to select a Task image.",
        cameraPermission: "Allow Pravah to take a Task image.",
        microphonePermission: false,
      },
    ],
    "expo-asset",
    [
      "expo-splash-screen",
      {
        image: "./assets/splash-icon.png",
        resizeMode: "contain",
        backgroundColor: "#f7f1e8",
        dark: {
          image: "./assets/splash-icon.png",
          backgroundColor: "#151118",
        },
      },
    ],
    [
      // Android home-screen widgets (src/widget, ADR-0026). Names must match
      // src/widget/widgetNames.ts; renaming one orphans placed widgets.
      "react-native-android-widget",
      {
        // Resolved against the working directory of the prebuild (apps/mobile),
        // reaching the hoisted workspace node_modules.
        fonts: [
          "../../node_modules/@expo-google-fonts/geist/400Regular/Geist_400Regular.ttf",
          "../../node_modules/@expo-google-fonts/geist/500Medium/Geist_500Medium.ttf",
          "../../node_modules/@expo-google-fonts/geist/600SemiBold/Geist_600SemiBold.ttf",
          "../../node_modules/@expo-google-fonts/geist-mono/500Medium/GeistMono_500Medium.ttf",
        ],
        widgets: [
          {
            name: "PravahToday",
            label: "Today",
            description: "Today's tasks. Tick them off from the home screen.",
            minWidth: "250dp",
            minHeight: "110dp",
            targetCellWidth: 4,
            targetCellHeight: 2,
            resizeMode: "horizontal|vertical",
            widgetCategory: "home_screen",
            updatePeriodMillis: 1800000,
          },
          {
            name: "PravahAgenda",
            label: "Agenda",
            description: "Overdue, today and tomorrow in one scrolling list.",
            minWidth: "250dp",
            minHeight: "250dp",
            targetCellWidth: 4,
            targetCellHeight: 4,
            resizeMode: "horizontal|vertical",
            widgetCategory: "home_screen",
            updatePeriodMillis: 1800000,
          },
          {
            name: "PravahFocus",
            label: "Focus",
            description: "What's left today and what's next.",
            minWidth: "110dp",
            minHeight: "110dp",
            targetCellWidth: 2,
            targetCellHeight: 2,
            resizeMode: "horizontal|vertical",
            widgetCategory: "home_screen",
            updatePeriodMillis: 1800000,
          },
          {
            name: "PravahCapture",
            label: "Capture",
            description: "Jump straight into capturing a task.",
            minWidth: "110dp",
            minHeight: "40dp",
            targetCellWidth: 2,
            targetCellHeight: 1,
            resizeMode: "horizontal",
            widgetCategory: "home_screen",
          },
          {
            name: "PravahCaptureIcon",
            label: "Quick capture",
            description: "One-tap capture.",
            minWidth: "40dp",
            minHeight: "40dp",
            targetCellWidth: 1,
            targetCellHeight: 1,
            resizeMode: "none",
            widgetCategory: "home_screen",
          },
        ],
      },
    ],
    "./plugins/withBuildPerformance",
  ],
  ios: {
    supportsTablet: true,
    bundleIdentifier: getPackageName(),
  },
  android: {
    package: getPackageName(),
    versionCode: androidVersionCode,
    permissions: ["REQUEST_INSTALL_PACKAGES"],
    blockedPermissions: [
      "android.permission.RECORD_AUDIO",
      "android.permission.FOREGROUND_SERVICE",
      "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
    ],
    adaptiveIcon: {
      foregroundImage: "./assets/adaptive-icon.png",
      backgroundColor: "#f7f1e8",
    },
    predictiveBackGestureEnabled: false,
  },
  web: {
    favicon: "./assets/favicon.png",
  },
  extra: IS_E2E ? {
    nativeFixture: true,
    eas: {
      // Observe requires an ID even in an isolated release fixture. Use the
      // nil UUID and a loopback sink rather than the production project.
      projectId: "00000000-0000-0000-0000-000000000000",
      observe: { endpointUrl: "http://127.0.0.1:8765/observe" },
    },
  } : {
    eas: {
      projectId: "0bafd3f9-d42e-426a-8662-08828e4e9f00",
    },
  },
  runtimeVersion: MOBILE_NATIVE_RUNTIME,
  updates: {
    enabled: !IS_E2E,
    url: "https://u.expo.dev/0bafd3f9-d42e-426a-8662-08828e4e9f00",
  },
};

export default config;
