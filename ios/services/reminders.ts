/** Push-Benachrichtigungen (expo-notifications). */

import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { session } from './sqlite';
import { savePushToken } from './backend';

const deviceName = Constants.deviceName ?? 'Federwerk iOS';

export async function requestNotificationPermission(): Promise<boolean> {
  const { status } = await Notifications.requestPermissionsAsync();
  return status === 'granted';
}

/** Expo Push Token beim shared Backend registrieren. */
export async function registerPushToken(): Promise<void> {
  const expected = session();
  const token = await Notifications.getExpoPushTokenAsync();
  if (expected !== session()) return;
  await savePushToken(token.data, deviceName);
}
