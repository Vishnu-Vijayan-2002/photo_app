import 'react-native-get-random-values';
/**
 * TetherFlow (formerly AeroShutter) - Real-Time Camera Tethering & Instant Cloud Upload
 * Entry Point
 */

import { AppRegistry } from 'react-native';
import App from './src/App';
import { name as appName } from './app.json';

AppRegistry.registerComponent('AeroShutter', () => App);
AppRegistry.registerComponent('TETHERFLOW', () => App);

