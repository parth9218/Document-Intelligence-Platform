import type { AppEnvironment } from '@/config/env';

export interface AppConfig {
  APP_ENV?: AppEnvironment;
  API_URL?: string;
  API_MODE?: 'api' | 'mock' | 'hybrid';
  APP_VERSION?: string;
}

declare global {
  interface Window {
    __APP_CONFIG__?: AppConfig;
  }
}
