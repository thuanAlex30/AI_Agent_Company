import {useState} from 'react';

// Keep the same form through initial session discovery. Once an owner is known,
// a new owner (or a cross-tab session reset) must discard the previous draft.
export function useFormIdentity(auth) {
  const owner = auth.status === 'unknown' ? undefined : auth.account?.id ?? null;
  const [scope, setScope] = useState({owner, key: 0});
  if (owner !== scope.owner) {
    setScope({owner, key: scope.owner === undefined ? scope.key : scope.key + 1});
  }
  return scope.key;
}
