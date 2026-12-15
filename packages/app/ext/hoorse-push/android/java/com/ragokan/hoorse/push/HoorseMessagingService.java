package com.ragokan.hoorse.push;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

/** FCM's deliveries to the app: token refreshes and Expo's messages (expo-notifications' ExpoFirebaseMessagingService). */
public final class HoorseMessagingService extends FirebaseMessagingService {
    @Override
    public void onNewToken(String token) {
        HoorsePush.broadcastToken(this, token);
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        HoorsePush.show(this, message);
    }
}
