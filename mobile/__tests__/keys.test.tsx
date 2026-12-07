/**
 * Duplicate-key regression: real telemetry can contain the same device string
 * on multiple mounts or repeated entities. uniqueKeys must make every key
 * unique WITHOUT random values, and React must render the list without the
 * duplicate-key warning.
 */

import React from 'react';
import { Text } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { uniqueKeys } from '../src/domain/keys';

function ListWithUniqueKeys(): React.JSX.Element {
  const items = [
    { id: 'same', label: 'first' },
    { id: 'same', label: 'second' },
    { id: 'same', label: 'third' },
    { id: 'other', label: 'fourth' },
  ];
  const keys = uniqueKeys(items, (item) => item.id);
  return (
    <>
      {items.map((item, index) => (
        <Text key={keys[index]}>{item.label}</Text>
      ))}
    </>
  );
}

describe('uniqueKeys', () => {
  it('suffixes only collisions and stays deterministic', () => {
    const keys = uniqueKeys(
      [{ id: 'a' }, { id: 'a' }, { id: 'b' }, { id: 'a' }],
      (item) => item.id,
    );
    expect(keys).toEqual(['a', 'a#1', 'b', 'a#2']);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('falls back to index for blank identities', () => {
    const keys = uniqueKeys([{ id: '' }, { id: '   ' }], (item) => item.id);
    expect(keys).toEqual(['item-0', 'item-1']);
  });

  it('renders duplicate entity ids without React duplicate-key warnings', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await render(<ListWithUniqueKeys />);
    expect(screen.getByText('first')).toBeTruthy();
    expect(screen.getByText('third')).toBeTruthy();
    const messages = errorSpy.mock.calls.flat().join(' ');
    expect(messages).not.toMatch(/same key|two children with the same/i);
    errorSpy.mockRestore();
  });
});
