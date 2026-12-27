import { createContext, useContext, useState, useEffect } from 'react';

// Only view choices are retained. The provider replaces this map on identity,
// permission or scope changes. Never store records, drafts or tokens here.
export function createWorkspaceMemory() {
  const values = new Map();
  return { has: key => values.has(key), get: key => values.get(key), remember: (key, value) => values.set(key, value) };
}

export const RecordIntent = createContext(null);
export const WorkspaceMemory = createContext(null);

export function useWorkspaceValue(key, initial) {
  const memory = useContext(WorkspaceMemory);
  const [value, setValue] = useState(() => {
    if (key && memory?.has(key)) return memory.get(key);
    return typeof initial === 'function' ? initial() : initial;
  });
  useEffect(() => {
    if (key) memory?.remember(key, value);
  }, [key, memory, value]);
  return [value, setValue];
}
