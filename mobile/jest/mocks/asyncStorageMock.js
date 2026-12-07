/* global jest */
/**
 * Deterministic in-memory AsyncStorage mock.
 *
 * Mapped in jest.config.js so every test file (and every transitive import
 * through the zustand persist middleware) uses this instead of the native
 * module. Implements the small surface that @tanstack + zustand persist use:
 * getItem / setItem / removeItem (+ a few extras for safety).
 */
const store = new Map();

module.exports = {
  __store: store,
  getItem: jest.fn(async (key) => {
    if (typeof key !== 'string') {
      throw new Error('AsyncStorage.getItem requires a string key');
    }
    return store.has(key) ? store.get(key) : null;
  }),
  setItem: jest.fn(async (key, value) => {
    if (typeof key !== 'string' || typeof value !== 'string') {
      throw new Error('AsyncStorage.setItem requires string key and value');
    }
    store.set(key, value);
    return null;
  }),
  removeItem: jest.fn(async (key) => {
    store.delete(key);
    return null;
  }),
  getAllKeys: jest.fn(async () => Array.from(store.keys())),
  multiRemove: jest.fn(async (keys) => {
    for (const key of keys) {
      store.delete(key);
    }
    return null;
  }),
  clear: jest.fn(async () => {
    store.clear();
    return null;
  }),
};
