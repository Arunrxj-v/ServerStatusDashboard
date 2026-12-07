/**
 * Jest configuration — React Native (bare CLI).
 *
 * - preset: the official @react-native/jest-preset (RN 0.88).
 * - setupFiles: the preset's RN environment + @testing-library/react-native
 *   (registers automatic cleanup between tests).
 * - transformIgnorePatterns: jest-expo style allowlist — ESM/shipped-source
 *   packages that must pass through Babel are listed in the negative
 *   lookahead; everything else in node_modules is left untransformed.
 * - moduleNameMapper: a deterministic in-memory AsyncStorage mock so zustand
 *   persistence tests never touch native storage.
 */
module.exports = {
  preset: '@react-native/jest-preset',
  // RN environment first (before the test framework), then RTL after the
  // jest globals (expect, afterEach) exist — RTL registers its matchers
  // and the automatic between-tests cleanup here.
  setupFiles: [require.resolve('@react-native/jest-preset/jest/setup.js')],
  setupFilesAfterEnv: ['@testing-library/react-native'],
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?|react-native-|@react-native-async-storage|@react-navigation|react-native-screens|react-native-keychain|react-native-svg|lucide-react-native|victory-native|react-native-skia|@shopify|d3-)/)',
  ],
  moduleNameMapper: {
    '^@react-native-async-storage/async-storage$':
      '<rootDir>/jest/mocks/asyncStorageMock.js',
    '^react-native-keychain$': '<rootDir>/jest/mocks/keychainMock.js',
    '^lucide-react-native$': '<rootDir>/jest/mocks/lucideMock.js',
  },
  testPathIgnorePatterns: ['/node_modules/', '/android/', '/ios/'],
};
