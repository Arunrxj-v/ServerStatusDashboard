/* global jest */
/**
 * Deterministic react-native-keychain stub.
 *
 * Mapped in jest.config.js so EVERY test (and every transitive import
 * through src/api/auth) avoids the real module, which calls
 * TurboModuleRegistry.getEnforcing at import time and throws under jest.
 * Individual tests override selected methods with jest.mock or by
 * re-implementing the jest.fn()s.
 */
module.exports = {
  ACCESSIBLE: {
    WHEN_UNLOCKED: 'AccessibleWhenUnlocked',
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'AccessibleWhenUnlockedThisDeviceOnly',
    AFTER_FIRST_UNLOCK: 'AccessibleAfterFirstUnlock',
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY:
      'AccessibleAfterFirstUnlockThisDeviceOnly',
    ALWAYS: 'AccessibleAlways',
    ALWAYS_THIS_DEVICE_ONLY: 'AccessibleAlwaysThisDeviceOnly',
    WHEN_PASSCODE_SET_THIS_DEVICE_ONLY: 'AccessibleWhenPasscodeSetThisDeviceOnly',
  },
  setGenericPassword: jest.fn(async () => true),
  getGenericPassword: jest.fn(async () => false),
  resetGenericPassword: jest.fn(async () => true),
  hasInternetCredentials: jest.fn(async () => false),
  setInternetCredentials: jest.fn(async () => true),
  getInternetCredentials: jest.fn(async () => false),
};
