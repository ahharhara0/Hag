import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.btcpuzzle.offline',
  appName: 'BTC Puzzle Offline',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
};

export default config;
