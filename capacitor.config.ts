import { CapacitorConfig } from '@capacitor/cli';

// Isolate the opt-in audio trial *before* `cap add`, including its providers,
// preferences and WebView. Neither .essai nor .audiop0 is an upgrade target.
const audioTrial = process.env.DSK_AUDIO_P0 === 'v04';
const config: CapacitorConfig = {
  appId: audioTrial ? 'com.dskmv.app.audiop0v04' : 'com.dskmv.app',
  appName: audioTrial ? 'DSK-MV Audio P0 v04' : 'DSK-MV-switcher',
  webDir: 'dist',
  // Ne pas verrouiller l'orientation : Android suit l'orientation de l'appareil.
  android: {
    // Autorise le WebSocket local vers DSK Audio Receiver sur le réseau privé.
    allowMixedContent: true
  },
  server: {
    androidScheme: 'https'
  }
};

export default config;
