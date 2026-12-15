// The Expo push token: what expo-notifications' getExpoPushTokenAsync POSTs on Android
// (packages/expo-notifications/src/getExpoPushTokenAsync.ts): the FCM token as `deviceToken`, `type: "fcm"`,
// the installation id as `deviceId` (lowercased), `development: false` (only iOS asks for the sandbox),
// the app id and the EAS project. The daemon sends through Expo's push service to that token.

/** Hoorse's Expo project (expo-notifications' `getExpoPushTokenAsync({ projectId })`). */
export const EXPO_PROJECT_ID = "1aa8dfc6-adf6-480f-8273-ab11563887b7";
/** The Android application id Expo's project holds FCM credentials for, when the app's own id is unknown. */
export const EXPO_APP_ID = "com.ragokan.hoorse";
export const EXPO_PUSH_TOKEN_URL = "https://exp.host/--/api/v2/push/getExpoPushToken";

export interface ExpoPushTokenInput {
  /** The FCM registration token. */
  deviceToken: string;
  /** This installation's id (expo-notifications' `InstallationId`, a UUID kept for the app's life). */
  deviceId: string;
  projectId?: string;
  appId?: string;
}

export interface ExpoPushTokenRequestBody {
  type: "fcm";
  deviceId: string;
  development: false;
  appId: string;
  deviceToken: string;
  projectId: string;
}

export function expoPushTokenRequestBody(input: ExpoPushTokenInput): ExpoPushTokenRequestBody {
  return {
    type: "fcm",
    deviceId: input.deviceId.toLowerCase(),
    development: false,
    appId: input.appId ?? EXPO_APP_ID,
    deviceToken: input.deviceToken,
    projectId: input.projectId ?? EXPO_PROJECT_ID,
  };
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  status: number;
  statusText?: string;
  text(): Promise<string>;
}>;

/** POSTs the request and reads `{ data: { expoPushToken } }`; rejects with the server's answer otherwise. */
export async function fetchExpoPushToken(input: ExpoPushTokenInput, fetchImpl: FetchLike): Promise<string> {
  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await fetchImpl(EXPO_PUSH_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(expoPushTokenRequestBody(input)),
    });
  } catch (error) {
    throw new Error(`Error encountered while fetching Expo token: ${String(error)}.`);
  }
  const text = await response.text().catch(() => "");
  if (!response.ok) {
    throw new Error(
      `Error encountered while fetching Expo token, expected an OK response, received: ${response.statusText || response.status} (body: "${text}").`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Expected a JSON response from server when fetching Expo token, received body: ${JSON.stringify(text)}.`);
  }
  const data = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "data") : null;
  const token = typeof data === "object" && data !== null ? Reflect.get(data, "expoPushToken") : null;
  if (typeof token !== "string" || !token) {
    throw new Error(`Malformed response from server, expected "{ data: { expoPushToken: string } }", received: ${text}.`);
  }
  return token;
}
