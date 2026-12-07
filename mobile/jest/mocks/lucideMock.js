/**
 * Jest mock for lucide-react-native.
 *
 * Lucide ships ESM `.mjs` files; the RN Jest preset does not transform `.mjs`
 * and the icons are irrelevant to logical rendering tests. A Proxy returns a
 * lightweight View for any named icon while preserving the module's shape.
 */

const React = require('react');
const { View } = require('react-native');

const IconStub = (props) =>
  React.createElement(View, { accessibilityLabel: props?.accessibilityLabel });

module.exports = new Proxy(
  {},
  {
    get: () => IconStub,
    has: () => true,
    ownKeys: () => ['default'],
    getOwnPropertyDescriptor: () => ({
      enumerable: true,
      configurable: true,
      value: IconStub,
    }),
  },
);
