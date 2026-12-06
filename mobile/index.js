/**
 * @format
 */

// Must be the very first import: gesture-handler patches native view config
// before any component (including Victory/Skia charts) mounts.
import 'react-native-gesture-handler';

import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
