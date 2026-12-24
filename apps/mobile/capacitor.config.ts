import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.takepill.mobile',
  appName: 'TakePill',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  plugins: {
    // Keep global fetch unpatched for AI streaming and local bundled assets;
    // invoke CapacitorHttp.request explicitly only inside allowlisted adapters.
    CapacitorHttp: {
      enabled: false,
    },
  },
};

export default config;
