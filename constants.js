// SPDX-License-Identifier: MIT

export const KEY_ORDER = 'element-order';
export const KEY_HIDDEN = 'hidden-elements';
export const KEY_AVAILABLE = 'available-elements';
export const KEY_DISABLED = 'disabled-elements';
export const KEY_TYPES = 'element-types';
export const KEY_AVATAR_SIZE = 'user-widget-avatar-size';
export const KEY_TEXT_SIZE = 'user-widget-text-size';
export const KEY_USER_WIDGET_ENABLED = 'user-widget-enabled';
export const KEY_SYSTEM_ITEMS_ORDER = 'system-items-order';
export const KEY_HIDDEN_SYSTEM_ITEMS = 'hidden-system-items';
export const KEY_BATTERY_SHOW_PERCENTAGE = 'battery-show-percentage';
export const KEY_BATTERY_SHOW_LOGO = 'battery-show-logo';
export const KEY_BATTERY_HIDE_ABOVE_ENABLED = 'battery-hide-above-enabled';
export const KEY_BATTERY_HIDE_ABOVE_THRESHOLD = 'battery-hide-above-threshold';
export const KEY_BATTERY_HIDE_PLUGGED_ENABLED = 'battery-hide-plugged-enabled';
export const KEY_BATTERY_HIDE_PLUGGED_THRESHOLD = 'battery-hide-plugged-threshold';
export const KEY_INDICATOR_ORDER = 'indicator-order';
export const KEY_DISABLED_INDICATORS = 'disabled-indicators';
export const KEY_AVAILABLE_INDICATORS = 'available-indicators';
export const KEY_SPLIT_NETWORK_INDICATOR = 'split-network-indicator';

export const SYSTEM_ROW_IDS = [
    'PowerToggle',
    'ScreenshotItem',
    'SettingsItem',
    'AirplaneModeItem',
    'DoNotDisturbItem',
    'LockItem',
    'ShutdownItem',
];

export const DEFAULT_ELEMENT_ORDER = [
    'UserWidget',
    'NMToggle',
    'BluetoothToggle',
    'BrightnessItem',
    'StreamSlider',
    'NightLightToggle',
    'RotationToggle',
    'RfkillToggle',
    'DarkModeToggle',
    'DoNotDisturbToggle',
    'PowerProfilesToggle',
    'KeyboardBrightnessToggle',
];

export const KIND_TILE = 'tile';
export const KIND_SLIDER = 'slider';
export const KIND_OTHER = 'other';

export const isSystemSpacerId = id => /^FlexibleSpacer#\d+$/.test(id);
