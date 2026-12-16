import { Capacitor } from '@capacitor/core';
import { Keyboard } from '@capacitor/keyboard';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar, Style } from '@capacitor/status-bar';
import type { AppTheme } from '../config/appConfig';

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export async function initializeAndroidBridge(theme: AppTheme): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    return;
  }

  try {
    await syncAndroidSystemBars(theme);
    if (isNativeAndroid()) {
      await Keyboard.setScroll({ isDisabled: false });
    }
    await SplashScreen.hide();
  } catch {
    // Bridge calls are guarded so web preview and older devices never fail
  }
}

export async function syncAndroidSystemBars(theme: AppTheme): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    return;
  }

  try {
    await StatusBar.setStyle({
      style: theme === 'dark' ? Style.Dark : Style.Light,
    });
    if (isNativeAndroid()) {
      await StatusBar.setBackgroundColor({
        color: theme === 'dark' ? '#07090f' : '#f8fafc',
      });
    }
  } catch {
    // Ignore unsupported platform calls
  }
}
