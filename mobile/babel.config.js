module.exports = {
  presets: ['module:@react-native/babel-preset'],
  // react-native-reanimated v4 requirement: the worklets Babel plugin must be
  // registered before any Reanimated/Skia chart code runs (see ADR-016).
  plugins: ['react-native-worklets/plugin'],
};
