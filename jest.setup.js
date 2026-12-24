// Mock AsyncStorage with the official in-memory jest mock so the config store's
// cache reads/writes work under test.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

// No test may reach the network. A suite that needs a response installs its
// own fetch mock; anything else that slips through fails fast instead of
// calling a real endpoint.
global.fetch = () => Promise.reject(new Error('network is disabled in tests'));
